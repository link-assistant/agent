#!/usr/bin/env bun
import { configureWire } from './json-standard/wire.ts';
import {
  config,
  initConfig,
  isVerbose,
  setVerbose,
  getConfigSnapshot,
} from './config/config.ts';
import { setProcessName } from './cli/process-name.ts';
import { HostConfigHint } from './config/host-config-hint.ts';
setProcessName('agent');
import { Server } from './server/server.ts';
import { Instance } from './project/instance.ts';
import { Log } from './util/log.ts';
import { parseModelConfig } from './cli/model-config.js';
import { formatEventLine, setLinoOutput } from './cli/event-format.ts';
import { buildRunOptions } from './cli/run-options.js';
import { historyOptions } from './session/history-window.ts';
import { readOutputSchema } from './cli/output-schema.ts';
// Bus is used via createBusEventSubscription in event-handler.js
import { Session } from './session/index.ts';
import { SessionPrompt } from './session/prompt.ts';
// EOL is reserved for future use
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import {
  createEventHandler,
  isValidJsonStandard,
} from './json-standard/index.ts';
import { McpCommand } from './cli/cmd/mcp.ts';
import { AuthCommand } from './cli/cmd/auth.ts';
import { ModelsCommand } from './cli/cmd/models.ts';
import { ToolsCommand } from './cli/cmd/tools.ts';
import { FormatError } from './cli/error.ts';
import { UI } from './cli/ui.ts';
import { errorText } from './util/error-text.ts';
import {
  createVerboseFetch,
  registerPendingStreamLogExitHandler,
} from './util/verbose-fetch.ts';
import {
  runContinuousServerMode,
  runContinuousDirectMode,
  resolveResumeSession,
  getHasError,
} from './cli/continuous-mode.js';
import { parseStreamJsonInput } from './cli/input-queue.js';
import { createBusEventSubscription } from './cli/event-handler.js';
import {
  outputStatus,
  outputError,
  outputHelp,
  setCompactJson,
  outputInput,
} from './cli/output.ts';
import stripAnsi from 'strip-ansi';
import { resolve as resolvePath } from 'path';
import { VERSION } from './version.ts';

// Version comes from the shared module so that `--version`, the process log
// and stored session records can never disagree (#285).
const pkg = { version: VERSION };

// Track if any errors occurred during execution
let hasError = false;

// Intercept stderr writes to ensure ALL output is JSON (#200)
// Bun runtime may print errors in plain text format (e.g., stack traces with source code)
// This interceptor wraps any non-JSON stderr output in a JSON envelope
const originalStderrWrite = process.stderr.write.bind(process.stderr);
process.stderr.write = function (chunk, encoding, callback) {
  const str = typeof chunk === 'string' ? chunk : chunk.toString();
  const trimmed = str.trim();
  if (!trimmed) {
    return originalStderrWrite(chunk, encoding, callback);
  }

  // Check if it's already valid JSON
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      JSON.parse(trimmed);
      return originalStderrWrite(formatEventLine(str), encoding, callback);
    } catch (_e) {
      // Not valid JSON, wrap it
    }
  }

  // Wrap non-JSON stderr output in JSON envelope.
  // Verbose/debug messages should use "type": "log", not "type": "error" (#235).
  const isVerboseMsg =
    trimmed.startsWith('[verbose]') || trimmed.startsWith('[debug]');
  const wrapped = isVerboseMsg
    ? `${JSON.stringify({
        type: 'log',
        level: 'debug',
        service: 'stderr',
        message: trimmed,
      })}\n`
    : `${JSON.stringify({
        type: 'error',
        errorType: 'RuntimeError',
        message: trimmed,
      })}\n`;
  return originalStderrWrite(formatEventLine(wrapped), encoding, callback);
};

// Install global error handlers to ensure non-zero exit codes
// All output is JSON to ensure machine-parsability (#200)
process.on('uncaughtException', (error) => {
  hasError = true;
  try {
    outputError({
      errorType: error?.name || 'UncaughtException',
      message: error?.message || String(error),
      stack: error?.stack,
      ...(error?.cause ? { cause: String(error.cause) } : {}),
    });
  } catch (_serializationError) {
    // Last resort: write minimal JSON directly to stderr
    process.stderr.write(
      `${JSON.stringify({
        type: 'error',
        errorType: 'UncaughtException',
        message: String(error),
      })}\n`
    );
  }
  process.exit(1);
});

process.on('unhandledRejection', (reason, _promise) => {
  hasError = true;
  try {
    const errorOutput = {
      errorType: 'UnhandledRejection',
      message: reason?.message || String(reason),
      stack: reason?.stack,
    };
    // If the error has a data property with a suggestion (e.g., ProviderModelNotFoundError), add it as a hint
    if (reason?.data?.suggestion) {
      errorOutput.hint = reason.data.suggestion;
    }
    // Include error data for debugging (#200)
    if (reason?.data) {
      errorOutput.data = reason.data;
    }
    outputError(errorOutput);
  } catch (_serializationError) {
    // Last resort: write minimal JSON directly to stderr
    process.stderr.write(
      `${JSON.stringify({
        type: 'error',
        errorType: 'UnhandledRejection',
        message: String(reason),
      })}\n`
    );
  }
  process.exit(1);
});

/**
 * Read stdin with optional timeout.
 * @param {number|null} timeout - Timeout in milliseconds. If null, wait indefinitely until EOF.
 * @returns {Promise<string>} - The stdin content
 */
function readStdinWithTimeout(timeout = null) {
  return new Promise((resolve) => {
    let data = '';
    let hasData = false;
    let timer = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
      }
      process.stdin.removeListener('data', onData);
      process.stdin.removeListener('end', onEnd);
      process.stdin.removeListener('error', onError);
    };

    const onData = (chunk) => {
      hasData = true;
      if (timer) {
        clearTimeout(timer);
      }
      data += chunk;
    };

    const onEnd = () => {
      cleanup();
      resolve(data);
    };

    const onError = () => {
      cleanup();
      resolve('');
    };

    // Only set timeout if specified (not null)
    if (timeout !== null) {
      timer = setTimeout(() => {
        if (!hasData) {
          process.stdin.pause();
          cleanup();
          resolve('');
        }
      }, timeout);
    }

    process.stdin.setEncoding('utf8');
    process.stdin.on('data', onData);
    process.stdin.on('end', onEnd);
    process.stdin.on('error', onError);
  });
}

/**
 * Read system message from files if specified
 * @param {object} argv - Command line arguments
 * @returns {object} - { systemMessage, appendSystemMessage }
 */
async function readSystemMessages(argv) {
  let systemMessage = argv['system-message'];
  let appendSystemMessage = argv['append-system-message'];
  const preset =
    argv['prompt-preset'] ??
    (config.toolPreset !== 'current' ? 'minimal' : 'current');
  if (
    systemMessage === undefined &&
    !argv['system-message-file'] &&
    preset !== 'current'
  ) {
    systemMessage = [
      preset === 'minimal'
        ? 'Complete the user task using the available tools. Verify changes and report the result concisely.'
        : '',
      appendSystemMessage,
    ]
      .filter(Boolean)
      .join('\n');
    appendSystemMessage = undefined;
  }

  if (argv['system-message-file']) {
    const resolvedPath = resolvePath(
      process.cwd(),
      argv['system-message-file']
    );
    const file = Bun.file(resolvedPath);
    if (!(await file.exists())) {
      outputError({
        errorType: 'FileNotFound',
        message: `System message file not found: ${argv['system-message-file']}`,
      });
      process.exit(1);
    }
    systemMessage = await file.text();
  }

  if (argv['append-system-message-file']) {
    const resolvedPath = resolvePath(
      process.cwd(),
      argv['append-system-message-file']
    );
    const file = Bun.file(resolvedPath);
    if (!(await file.exists())) {
      outputError({
        errorType: 'FileNotFound',
        message: `Append system message file not found: ${argv['append-system-message-file']}`,
      });
      process.exit(1);
    }
    appendSystemMessage = await file.text();
  }

  if (systemMessage !== undefined && appendSystemMessage !== undefined) {
    systemMessage = [systemMessage, appendSystemMessage]
      .filter(Boolean)
      .join('\n');
    appendSystemMessage = undefined;
  }
  return { systemMessage, appendSystemMessage };
}

function getInputFormat(argv) {
  return argv['input-format'] || argv.inputFormat || 'text';
}

function getAcceptedInputFormats(inputFormat, isInteractive) {
  if (inputFormat === 'stream-json') {
    return ['Claude stream-json user frames'];
  }
  return isInteractive
    ? ['JSON object with "message" field', 'Plain text']
    : ['JSON object with "message" field'];
}

async function runAgentMode(argv, request) {
  // Log version and command info in verbose mode using lazy logging
  Log.Default.info(() => ({
    message: 'Agent started',
    version: pkg.version,
    command: process.argv.join(' '),
    workingDirectory: process.cwd(),
    scriptPath: import.meta.path,
  }));
  if (config.dryRun) {
    Log.Default.info(() => ({
      message: 'Dry run mode enabled',
      mode: 'dry-run',
    }));
  }

  // Validate and get JSON standard
  const jsonStandard = argv['json-standard'];
  if (!isValidJsonStandard(jsonStandard)) {
    outputStatus({
      type: 'error',
      errorType: 'ValidationError',
      message: `Invalid JSON standard: ${jsonStandard}. Use "opencode" or "claude".`,
    });
    process.exit(1);
  }

  const { systemMessage, appendSystemMessage } = await readSystemMessages(argv);

  // Logging is already initialized in middleware, no need to call Log.init() again

  // Wrap in Instance.provide for OpenCode infrastructure
  // parseModelConfig must be called inside Instance.provide to access provider state
  await Instance.provide({
    directory: process.cwd(),
    fn: async () => {
      // Parse model config inside Instance.provide context
      // This allows parseModelWithResolution to access the provider state
      const { providerID, modelID, compactionModel } = await parseModelConfig(
        argv,
        outputError,
        outputStatus
      );

      if (argv.server) {
        // SERVER MODE: Start server and communicate via HTTP
        await runServerMode(
          argv,
          request,
          providerID,
          modelID,
          systemMessage,
          appendSystemMessage,
          jsonStandard,
          compactionModel,
          generationOptions(argv)
        );
      } else {
        // DIRECT MODE: Run everything in single process
        await runDirectMode(
          argv,
          request,
          providerID,
          modelID,
          systemMessage,
          appendSystemMessage,
          jsonStandard,
          compactionModel,
          generationOptions(argv)
        );
      }
    },
  });

  // Explicitly exit to ensure process terminates (#213)
  Log.Default.info(() => ({
    message: 'Agent exiting',
    hasError,
    uptimeSeconds: Math.round(process.uptime()),
  }));
  process.exit(hasError ? 1 : 0);
}

/**
 * Run agent in continuous stdin mode
 * Keeps accepting input until EOF or SIGINT
 * @param {object} argv - Command line arguments
 */
async function runContinuousAgentMode(argv) {
  const compactJson = argv['compact-json'] === true;
  // Log version and command info in verbose mode using lazy logging
  Log.Default.info(() => ({
    message: 'Agent started (continuous mode)',
    version: pkg.version,
    command: process.argv.join(' '),
    workingDirectory: process.cwd(),
    scriptPath: import.meta.path,
  }));
  if (config.dryRun) {
    Log.Default.info(() => ({
      message: 'Dry run mode enabled',
      mode: 'dry-run',
    }));
  }

  // Validate and get JSON standard
  const jsonStandard = argv['json-standard'];
  if (!isValidJsonStandard(jsonStandard)) {
    outputStatus(
      {
        type: 'error',
        message: `Invalid JSON standard: ${jsonStandard}. Use "opencode" or "claude".`,
      },
      compactJson
    );
    process.exit(1);
  }

  const { systemMessage, appendSystemMessage } = await readSystemMessages(argv);

  // Wrap in Instance.provide for OpenCode infrastructure
  // parseModelConfig must be called inside Instance.provide to access provider state
  await Instance.provide({
    directory: process.cwd(),
    fn: async () => {
      // Parse model config inside Instance.provide context
      // This allows parseModelWithResolution to access the provider state
      const { providerID, modelID, compactionModel } = await parseModelConfig(
        argv,
        outputError,
        outputStatus
      );

      if (argv.server) {
        // SERVER MODE: Start server and communicate via HTTP
        await runContinuousServerMode(
          argv,
          providerID,
          modelID,
          systemMessage,
          appendSystemMessage,
          jsonStandard,
          compactionModel,
          generationOptions(argv)
        );
      } else {
        // DIRECT MODE: Run everything in single process
        await runContinuousDirectMode(
          argv,
          providerID,
          modelID,
          systemMessage,
          appendSystemMessage,
          jsonStandard,
          compactionModel,
          generationOptions(argv)
        );
      }
    },
  });

  // Continuous mode tracks its own error state in its module scope — fold it
  // in here, otherwise a fatal run always exits 0 (#290, recurrence of #22).
  if (getHasError()) {
    hasError = true;
  }

  // Explicitly exit to ensure process terminates (#213)
  Log.Default.info(() => ({
    message: 'Agent exiting',
    hasError,
    uptimeSeconds: Math.round(process.uptime()),
  }));
  process.exit(hasError ? 1 : 0);
}

function generationOptions(argv) {
  const { temperature, reasoningEffort, maxOutputTokens, structuredOutput } =
    argv;
  return {
    temperature,
    structuredOutput,
    ...(reasoningEffort !== undefined || maxOutputTokens !== undefined
      ? { completion: { reasoningEffort, maxOutputTokens } }
      : {}),
  };
}

async function runServerMode(
  argv,
  request,
  providerID,
  modelID,
  systemMessage,
  appendSystemMessage,
  jsonStandard,
  compactionModel,
  generation
) {
  const compactJson = argv['compact-json'] === true;

  // Start server like OpenCode does
  const server = Server.listen({ port: 0, hostname: '127.0.0.1' });
  let unsub = null;

  try {
    // Check if we should resume an existing session
    const resumeInfo = await resolveResumeSession(argv, compactJson);

    let sessionID;

    if (resumeInfo) {
      // Use the resumed/forked session
      sessionID = resumeInfo.sessionID;
    } else {
      // Create a new session
      const localVerboseFetch = createVerboseFetch(fetch, { caller: 'cli' });
      const createRes = await localVerboseFetch(
        `http://${server.hostname}:${server.port}/session`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        }
      );
      const session = await createRes.json();
      sessionID = session.id;

      if (!sessionID) {
        throw new Error('Failed to create session');
      }
    }

    // Create event handler for the selected JSON standard.
    // The resolved model rides along so the Claude `init` event reports it (#295).
    const eventHandler = createEventHandler(jsonStandard, sessionID, {
      model: `${providerID}/${modelID}`,
    });

    // Subscribe to all bus events and output in selected format
    const { unsub: eventUnsub } = createBusEventSubscription({
      sessionID,
      eventHandler,
      onError: () => {
        hasError = true;
      },
    });
    unsub = eventUnsub;

    // Send message to session with specified model
    const message = request.message || 'hi';
    const parts = [{ type: 'text', text: message }];

    // Start the prompt (don't wait for the body, events come via Bus)
    const requestPromise = fetch(
      `http://${server.hostname}:${server.port}/session/${sessionID}/message`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parts,
          model: {
            providerID,
            modelID,
          },
          compactionModel,
          system: systemMessage,
          appendSystem: appendSystemMessage,
          ...generation,
        }),
      }
    )
      // Read the reply to the end: it completes only after the prompt has
      // returned, successful or not (issue #335).
      .then((response) => response.text())
      .catch((error) => {
        hasError = true;
        eventHandler.output({
          type: 'error',
          timestamp: Date.now(),
          sessionID,
          message: errorText(error),
          error: error instanceof Error ? error.message : String(error),
        });
      });

    // Wait for the request (its rejection must be observed, see
    // runDirectMode, #290). `session.idle` is published before the reply is
    // written, so the idle event has been handled by then; if the prompt
    // failed before its loop started there is no idle event at all, and
    // waiting for it hung the process (issue #335).
    await requestPromise;
  } finally {
    // Always clean up resources
    if (unsub) {
      unsub();
    }
    server.stop();
    await Instance.dispose();
  }
}

async function runDirectMode(
  argv,
  request,
  providerID,
  modelID,
  systemMessage,
  appendSystemMessage,
  jsonStandard,
  compactionModel,
  generation
) {
  const compactJson = argv['compact-json'] === true;

  // DIRECT MODE: Run in single process without server
  let unsub = null;

  try {
    // Check if we should resume an existing session
    const resumeInfo = await resolveResumeSession(argv, compactJson);

    let sessionID;

    if (resumeInfo) {
      // Use the resumed/forked session
      sessionID = resumeInfo.sessionID;
    } else {
      // Create a new session directly
      const session = await Session.createNext({
        directory: process.cwd(),
      });
      sessionID = session.id;
    }

    // Create event handler for the selected JSON standard.
    // The resolved model rides along so the Claude `init` event reports it (#295).
    const eventHandler = createEventHandler(jsonStandard, sessionID, {
      model: `${providerID}/${modelID}`,
    });

    // Subscribe to all bus events and output in selected format
    const { unsub: eventUnsub } = createBusEventSubscription({
      sessionID,
      eventHandler,
      onError: () => {
        hasError = true;
      },
    });
    unsub = eventUnsub;

    // Send message to session directly
    const message = request.message || 'hi';
    const parts = [{ type: 'text', text: message }];

    // Start the prompt directly without HTTP
    const promptPromise = SessionPrompt.prompt({
      sessionID,
      parts,
      model: {
        providerID,
        modelID,
      },
      compactionModel,
      system: systemMessage,
      appendSystem: appendSystemMessage,
      ...generation,
    }).catch((error) => {
      hasError = true;
      eventHandler.output({
        type: 'error',
        timestamp: Date.now(),
        sessionID,
        message: errorText(error),
        error: error instanceof Error ? error.message : String(error),
      });
    });

    // Wait for the prompt itself. A fatal failure publishes `session.idle`
    // while unwinding, so awaiting only the idle event let the process exit
    // before the rejection handler above ran — no error record, exit code 0
    // (#290). `session.idle` is published synchronously before `prompt`
    // settles, so its output has been written by then; and a prompt that
    // fails before its loop starts never goes idle, so also waiting for the
    // idle event hung the process (issue #335).
    await promptPromise;
  } finally {
    // Always clean up resources
    if (unsub) {
      unsub();
    }
    await Instance.dispose();
  }
}

async function main() {
  try {
    // Parse command line arguments with subcommands
    const yargsInstance = yargs(hideBin(process.argv))
      .scriptName('agent')
      .usage('$0 [command] [options]')
      .version(pkg.version)
      // MCP subcommand
      .command(McpCommand)
      // Auth subcommand
      .command(AuthCommand)
      // Models subcommand (list, --discover, --refresh, --free)
      .command(ModelsCommand)
      .command(ToolsCommand)
      // Default command for agent mode (when no subcommand specified)
      .command({
        command: ['run [message..]', '$0'],
        describe: 'Run agent in interactive or stdin mode (default)',
        builder: buildRunOptions,
        handler: async (argv) => {
          config.history = historyOptions(argv);
          config.disableAutocompact =
            argv['auto-compaction'] === undefined
              ? config.disableAutocompact || !!config.history
              : !argv['auto-compaction'];
          config.saveCompactionCheckpoints =
            argv['save-compaction-checkpoints'];
          config.experimentalConversationSummary =
            argv['experimental-conversation-summary'];
          argv.structuredOutput = await readOutputSchema(
            argv['json-schema'],
            argv['lino-schema']
          );
          if (argv.structuredOutput && config.dryRun) {
            throw new Error(
              'Structured output requires a model and cannot be used with --dry-run.'
            );
          }
          // Check both CLI flag and environment variable for compact JSON mode
          const compactJson =
            argv['compact-json'] === true || config.compactJson;

          // Both --prompt and a positional run message bypass stdin.
          const prompt =
            argv.prompt ??
            (argv.message?.length ? argv.message.join(' ') : undefined);
          if (
            argv.protocol &&
            (prompt !== undefined || !argv['disable-stdin'])
          ) {
            await runContinuousAgentMode({ ...argv, prompt });
            return;
          }
          if (prompt) {
            const request = { message: prompt };
            await runAgentMode(argv, request);
            return;
          }

          // Check if --disable-stdin was set without --prompt
          if (argv['disable-stdin']) {
            // Output a helpful message suggesting to use --prompt
            outputError(
              {
                errorType: 'ValidationError',
                message:
                  'No prompt provided. Use -p/--prompt to specify a message, or remove --disable-stdin to read from stdin.',
                hint: 'Example: agent -p "Hello, how are you?"',
              },
              compactJson
            );
            process.exit(1);
          }

          // Check if stdin is a TTY (interactive terminal)
          if (process.stdin.isTTY) {
            // Enter interactive terminal mode with continuous listening
            const inputFormat = getInputFormat(argv);
            const isInteractive =
              inputFormat === 'stream-json'
                ? false
                : argv.interactive !== false;
            const autoMerge =
              inputFormat === 'stream-json'
                ? false
                : argv['auto-merge-queued-messages'] !== false;
            const alwaysAcceptStdin = argv['always-accept-stdin'] !== false;

            // Exit if --no-always-accept-stdin is set (single message mode not supported in TTY)
            if (!alwaysAcceptStdin) {
              outputError(
                {
                  errorType: 'ValidationError',
                  message:
                    'Single message mode (--no-always-accept-stdin) is not supported in interactive terminal mode.',
                  hint: 'Use piped input or --prompt for single messages.',
                },
                compactJson
              );
              process.exit(1);
            }

            outputStatus(
              {
                type: 'status',
                mode: 'interactive-terminal',
                message:
                  'Agent CLI in interactive terminal mode. Type your message and press Enter.',
                hint: 'Press CTRL+C to exit. Use --help for options.',
                acceptedFormats: getAcceptedInputFormats(
                  inputFormat,
                  isInteractive
                ),
                options: {
                  inputFormat,
                  interactive: isInteractive,
                  autoMergeQueuedMessages: autoMerge,
                  alwaysAcceptStdin,
                  compactJson,
                },
              },
              compactJson
            );

            // Use continuous mode for interactive terminal
            await runContinuousAgentMode(argv);
            return;
          }

          // stdin is piped - enter stdin listening mode
          const inputFormat = getInputFormat(argv);
          const isInteractive =
            inputFormat === 'stream-json' ? false : argv.interactive !== false;
          const autoMerge =
            inputFormat === 'stream-json'
              ? false
              : argv['auto-merge-queued-messages'] !== false;
          const alwaysAcceptStdin = argv['always-accept-stdin'] !== false;

          outputStatus(
            {
              type: 'status',
              mode: 'stdin-stream',
              message: alwaysAcceptStdin
                ? 'Agent CLI in continuous listening mode. Accepts JSON and plain text input.'
                : 'Agent CLI in single-message mode. Accepts JSON and plain text input.',
              hint: 'Press CTRL+C to exit. Use --help for options.',
              acceptedFormats: getAcceptedInputFormats(
                inputFormat,
                isInteractive
              ),
              options: {
                inputFormat,
                interactive: isInteractive,
                autoMergeQueuedMessages: autoMerge,
                alwaysAcceptStdin,
                compactJson,
              },
            },
            compactJson
          );

          // Use continuous mode if --always-accept-stdin is enabled (default)
          if (alwaysAcceptStdin) {
            await runContinuousAgentMode(argv);
            return;
          }

          // Single-message mode (--no-always-accept-stdin)
          const timeout = argv['stdin-stream-timeout'] ?? null;
          const input = await readStdinWithTimeout(timeout);
          const trimmedInput = input.trim();

          if (trimmedInput === '') {
            outputStatus(
              {
                type: 'status',
                message: 'No input received. Exiting.',
              },
              compactJson
            );
            yargsInstance.showHelp();
            process.exit(0);
          }

          // Try to parse as JSON, if it fails treat it as plain text message
          let request;
          if (inputFormat === 'stream-json') {
            try {
              const firstFrame = trimmedInput
                .split(/\r?\n/)
                .find((line) => line.trim());
              request = parseStreamJsonInput(firstFrame || '');
              if (request.kind !== 'message') {
                throw new Error(
                  `Expected stream-json user frame, received ${request.kind}`
                );
              }
            } catch (error) {
              outputError(
                {
                  errorType: 'ValidationError',
                  message:
                    error instanceof Error ? error.message : String(error),
                  hint: 'Provide one Claude stream-json user frame per line.',
                },
                compactJson
              );
              process.exit(1);
            }
          } else {
            try {
              request = JSON.parse(trimmedInput);
            } catch (_e) {
              // Not JSON
              if (!isInteractive) {
                // In non-interactive mode, only accept JSON
                outputError(
                  {
                    errorType: 'ValidationError',
                    message:
                      'Invalid JSON input. In non-interactive mode (--no-interactive), only JSON input is accepted.',
                    hint: 'Use --interactive to accept plain text, or provide valid JSON: {"message": "your text"}',
                  },
                  compactJson
                );
                process.exit(1);
              }
              // In interactive mode, treat as plain text message
              request = {
                message: trimmedInput,
              };
            }
          }

          // Output input confirmation in JSON format
          outputInput(
            {
              raw: trimmedInput,
              parsed: request,
              format:
                inputFormat === 'stream-json'
                  ? 'stream-json'
                  : isInteractive
                    ? 'text'
                    : 'json',
            },
            compactJson
          );

          // Run agent mode
          await runAgentMode(argv, request);
        },
      })
      // Initialize centralized config and flags from CLI args + env vars + .lenv.
      // Uses lino-arguments getenv() for env var resolution (case-insensitive,
      // type-preserving, .lenv support).
      // See: https://github.com/link-foundation/lino-arguments
      // See: https://github.com/link-assistant/agent/issues/227
      .middleware(async (argv) => {
        if (argv._[0] === 'tools') {
          return;
        }
        // Initialize global config using makeConfig from lino-arguments.
        // Resolves CLI args + env vars + .lenv files in one place.
        // After this call, the global `config` variable is fully resolved.
        // See: https://github.com/link-foundation/lino-arguments
        initConfig();
        const standard = argv['json-standard'];
        if (
          !argv.protocol &&
          standard &&
          !['opencode', 'claude'].includes(standard)
        ) {
          argv.protocol = standard;
        }
        setLinoOutput((argv.outputFormat ?? argv.wireFormat) === 'lino');
        if (argv.wireFormat || argv.inputFormat === 'lino') {
          argv.protocol ??= 'unified';
        }
        if (argv.protocol) {
          configureWire(argv.protocol, config.verbose);
          if (argv.wireFormat === 'lino') {
            argv['input-format'] = 'lino';
          }
          argv['json-standard'] = 'opencode';
        }

        // OpenCode's explicit run --format json emits one record per line.
        if (argv._[0] === 'run' && argv.outputFormat === 'json') {
          argv['compact-json'] = true;
        }
        if (argv['compact-json'] === true) {
          config.compactJson = true;
        }
        const isCompact = config.compactJson;
        if (isCompact) {
          setCompactJson(true);
        }

        // Sync verbose to env var for subprocess resilience.
        if (config.verbose) {
          setVerbose(true);
        }

        // Initialize logging.
        await Log.init({
          print: isVerbose(),
          level: isVerbose() ? 'DEBUG' : 'INFO',
          compactJson: isCompact,
        });

        // Always log the resolved configuration as JSON.
        // This is critical for debugging — shows exactly what config was resolved
        // from CLI args, env vars, and .lenv files combined.
        Log.Default.info(() => ({
          type: 'config',
          message: 'Agent configuration resolved',
          source: 'lino-arguments (CLI args > env vars > .lenv > defaults)',
          config: getConfigSnapshot(),
        }));

        // A host that relocates XDG_CONFIG_HOME to deliver agent config also
        // hides gh/git credentials from the agent's tool calls (#314).
        const hostConfigHint = HostConfigHint.detect();
        if (hostConfigHint) {
          Log.Default.warn(() => hostConfigHint);
        }

        // Global fetch monkey-patch for verbose HTTP logging (#221).
        if (!globalThis.__agentVerboseFetchInstalled) {
          globalThis.fetch = createVerboseFetch(globalThis.fetch, {
            caller: 'global',
          });
          globalThis.__agentVerboseFetchInstalled = true;
          // Register handler to warn about pending stream logs at process exit (#231)
          registerPendingStreamLogExitHandler();
        }
      })
      .fail((msg, err, yargs) => {
        // Handle errors from command handlers
        if (err) {
          // Check if it's a CancelledError (user pressed ESC)
          if (UI.CancelledError.isInstance(err)) {
            // Exit silently without showing error or help text
            process.exit(0);
          }

          // Format other errors using FormatError
          const formatted = FormatError(err);
          if (formatted) {
            outputError({
              errorType: err.name || 'Error',
              message: formatted,
            });
          } else {
            // Fallback to default error formatting
            outputError({
              errorType: err.name || 'Error',
              message: err.message || String(err),
            });
          }
          process.exit(1);
        }

        // Handle validation messages (msg without err) - informational, not an error
        // Display help text on stdout (industry standard: git, gh, npm all use stdout for help)
        if (msg) {
          outputHelp({
            message: msg,
            hint: stripAnsi(yargs.help()),
          });
          process.exit(0);
        }
      })
      .help();

    // Parse arguments (handlers will be called automatically)
    await yargsInstance.argv;
  } catch (error) {
    hasError = true;
    outputError({
      timestamp: Date.now(),
      errorType: error instanceof Error ? error.name : 'Error',
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    process.exit(1);
  }
}

// Awaited on purpose: everything the CLI does happens inside this promise, and
// on Windows nothing else holds the process open while startup waits on async
// filesystem I/O — the event loop drains and Bun exits 0 mid-run, so the CLI
// prints its startup logs, never contacts the provider and reports success.
// See: https://github.com/link-assistant/agent/issues/306
await main();
