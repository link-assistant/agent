/**
 * Continuous stdin mode for the Agent CLI.
 * Keeps the session alive and processes messages as they arrive.
 */

import { traceStream } from './stream-trace.ts';
import { MCP } from '../mcp/index.ts';
import { Server } from '../server/server.ts';
import { Instance } from '../project/instance.ts';
import { Bus } from '../bus/index.ts';
import { Session } from '../session/index.ts';
import { SessionPrompt } from '../session/prompt.ts';
import { createEventHandler, serializeOutput } from '../json-standard/index.ts';
import { createContinuousStdinReader } from './input-queue.js';
import { outputBusEvent } from './event-handler.js';
import { errorText } from '../util/error-text.ts';
import { Permission } from '../permission/index.ts';
import { Log } from '../util/log.ts';
import { config } from '../config/config.ts';
import { waitForOutput } from '../json-standard/wire.ts';
import { createProtocolHandler } from '../json-standard/protocol.js';
import { parseProtocolInput } from '../json-standard/input.js';
import { outputStatus, outputError, outputInput } from './output.ts';

// Shared error tracking
let hasError = false;

/**
 * Set error state
 * @param {boolean} value - Error state value
 */
export function setHasError(value) {
  hasError = value;
}

/**
 * Get error state
 * @returns {boolean}
 */
export function getHasError() {
  return hasError;
}

// outputStatus is now imported from './output.ts'
// It outputs to stdout for non-error messages, stderr for errors

// Logger for resume operations
const log = Log.create({ service: 'resume' });

function getInputFormat(argv) {
  return argv['input-format'] || argv.inputFormat || 'text';
}

function outputConsumedInput({
  message,
  jsonStandard,
  sessionID,
  compactJson,
}) {
  const raw = message.raw || message.message || message.system || '';
  if (
    jsonStandard === 'claude' &&
    message.kind === 'message' &&
    message.format === 'stream-json'
  ) {
    process.stdout.write(
      serializeOutput(
        {
          type: 'message',
          timestamp: new Date().toISOString(),
          session_id: sessionID,
          role: 'user',
          content: [{ type: 'text', text: message.message ?? '' }],
        },
        'claude'
      )
    );
    return;
  }

  if (jsonStandard === 'claude') {
    return;
  }

  outputInput(
    {
      raw,
      parsed: message.parsed || message,
      format: message.format || 'text',
      kind: message.kind || 'message',
    },
    compactJson
  );
}

function outputInputParseError(error, line, compactJson) {
  hasError = true;
  outputError(
    {
      errorType: 'ValidationError',
      message: error instanceof Error ? error.message : String(error),
      raw: line,
    },
    compactJson
  );
}

/**
 * Resolve the session to use based on --resume, --continue, and --no-fork options.
 * Returns the session ID to use, handling forking as needed.
 * @param {object} argv - Command line arguments
 * @param {boolean} compactJson - Whether to use compact JSON output
 * @returns {Promise<{sessionID: string, wasResumed: boolean, wasForked: boolean} | null>} - Session info or null if new session should be created
 * @export
 */
export async function resolveResumeSession(argv, compactJson) {
  const resumeSessionID = argv.resume;
  const shouldContinue = argv.continue === true;
  const noFork =
    argv['no-fork'] === true || argv.noFork === true || argv.fork === false;

  // If neither --resume nor --continue is specified, return null to create new session
  if (!resumeSessionID && !shouldContinue) {
    return null;
  }

  let targetSessionID = resumeSessionID;

  // If --continue is specified, find the most recent session
  if (shouldContinue && !targetSessionID) {
    let mostRecentSession = null;
    let mostRecentTime = 0;

    for await (const session of Session.list()) {
      // Skip child sessions (those with parentID) - find top-level sessions only
      if (session.parentID) {
        continue;
      }

      if (session.time.updated > mostRecentTime) {
        mostRecentTime = session.time.updated;
        mostRecentSession = session;
      }
    }

    if (!mostRecentSession) {
      outputError(
        {
          errorType: 'SessionNotFound',
          message:
            'No existing sessions found to continue. Start a new session first.',
        },
        compactJson
      );
      process.exit(1);
    }

    targetSessionID = mostRecentSession.id;
    log.info(() => ({
      message: 'Found most recent session to continue',
      sessionID: targetSessionID,
      title: mostRecentSession.title,
    }));
  }

  // Verify the session exists
  let existingSession;
  try {
    existingSession = await Session.get(targetSessionID);
  } catch (_error) {
    // Session.get throws an error when the session doesn't exist
    outputError(
      {
        errorType: 'SessionNotFound',
        message: `Session not found: ${targetSessionID}`,
      },
      compactJson
    );
    process.exit(1);
  }

  if (!existingSession) {
    outputError(
      {
        errorType: 'SessionNotFound',
        message: `Session not found: ${targetSessionID}`,
      },
      compactJson
    );
    process.exit(1);
  }

  log.info(() => ({
    message: 'Resuming session',
    sessionID: targetSessionID,
    title: existingSession.title,
    noFork,
  }));

  // If --no-fork is specified, continue in the same session
  if (noFork) {
    outputStatus(
      {
        type: 'status',
        mode: 'resume',
        message: `Continuing session without forking: ${targetSessionID}`,
        sessionID: targetSessionID,
        title: existingSession.title,
        forked: false,
      },
      compactJson
    );

    return {
      sessionID: targetSessionID,
      wasResumed: true,
      wasForked: false,
    };
  }

  // Fork the session to a new UUID (default behavior)
  const forkedSession = await Session.fork({
    sessionID: targetSessionID,
  });

  outputStatus(
    {
      type: 'status',
      mode: 'resume',
      message: `Forked session ${targetSessionID} to new session: ${forkedSession.id}`,
      originalSessionID: targetSessionID,
      sessionID: forkedSession.id,
      title: forkedSession.title,
      forked: true,
    },
    compactJson
  );

  log.info(() => ({
    message: 'Forked session',
    originalSessionID: targetSessionID,
    newSessionID: forkedSession.id,
  }));

  return {
    sessionID: forkedSession.id,
    wasResumed: true,
    wasForked: true,
  };
}

// Both transports have the same turn lifecycle. The prompt promise settles
// after idle, including the rejection path where idle can precede the error.
export function runContinuousServerMode(...args) {
  return runStream(true, ...args);
}
export function runContinuousDirectMode(...args) {
  return runStream(false, ...args);
}

async function runStream(
  useServer,
  argv,
  providerID,
  modelID,
  system,
  appendSystem,
  jsonStandard,
  compactionModel,
  generation
) {
  traceStream('session.prepare');
  const compactJson = argv['compact-json'] === true || config.compactJson;
  const inputFormat = getInputFormat(argv);
  const server = useServer
    ? Server.listen({ port: 0, hostname: '127.0.0.1' })
    : null;
  let unsub, reader, signalHandler;
  try {
    const resumeInfo = await resolveResumeSession(argv, compactJson);
    const sessionID =
      resumeInfo?.sessionID ??
      (await Session.createNext({ directory: Instance.directory })).id;
    const handler = argv.protocol
      ? createProtocolHandler(
          argv.protocol,
          sessionID,
          undefined,
          MCP.toolSource
        )
      : createEventHandler(jsonStandard, sessionID, {
          model: `${providerID}/${modelID}`,
        });
    const pending = [];
    let queuedLength = 0;
    let interrupted = false;
    let busy = false,
      ended = false,
      stop = false;
    const done = Promise.withResolvers();
    const end = () => {
      ended = true;
      Permission.clearSession(sessionID);
      if (!busy) {
        done.resolve();
      }
    };
    unsub = Bus.subscribeAll((event) => {
      if (
        event.type === 'session.before_step' &&
        event.properties.sessionID === sessionID
      ) {
        traceStream('step.begin');
        if (interrupted) {
          return SessionPrompt.cancel(sessionID);
        }
        // Feed steering into the next model call without starting another
        // session loop. The bus awaits this callback before loading history.
        if (event.properties.step > 0 && pending[0]?.steer) {
          const next = take();
          outputConsumedInput({
            message: next,
            jsonStandard,
            sessionID,
            compactJson,
          });
          handler.steer(next.request);
          return SessionPrompt.prompt({ ...next.request, noReply: true });
        }
      }
      outputBusEvent({
        event,
        interrupted,
        sessionID,
        eventHandler: handler,
        onError: () => {
          hasError = true;
        },
      });
      if (
        ended &&
        event.type === 'permission.updated' &&
        event.properties.sessionID === sessionID
      ) {
        Permission.clearSession(sessionID);
      }
      return waitForOutput();
    });

    function prepare(message) {
      const options = argv.protocol ? { ...message.options } : {};
      const base = options.system ?? system;
      const extra = options.appendSystem ?? appendSystem;
      if (
        base !== undefined &&
        extra &&
        typeof base === 'string' &&
        typeof extra === 'string'
      ) {
        options.system = [base, extra].filter(Boolean).join('\n');
        options.appendSystem = undefined;
      }
      const request = SessionPrompt.PromptInput.safeParse({
        system,
        appendSystem,
        compactionModel,
        ...generation,
        parts: [{ type: 'text', text: message.message ?? 'hi' }],
        ...options,
        model: config.dryRun
          ? { providerID, modelID }
          : { providerID, modelID, ...options.model },
        completion: options.completion
          ? { ...generation.completion, ...options.completion }
          : generation.completion,
        sessionID,
      });
      if (!request.success) {
        throw request.error;
      }
      return request.data;
    }

    function take() {
      const next = pending.shift();
      queuedLength -= next.length;
      return next;
    }

    async function runTurn(message) {
      const { request } = message;
      outputConsumedInput({ message, jsonStandard, sessionID, compactJson });
      handler.begin?.(request);
      if (!server) {
        await SessionPrompt.prompt(request);
        return;
      }
      const response = await fetch(
        `http://${server.hostname}:${server.port}/session/${sessionID}/message`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        }
      );
      const body = await response.text();
      if (!response.ok || !body) {
        throw new Error(body || 'Empty session response');
      }
    }

    async function drain() {
      busy = true;
      while (!stop && pending.length) {
        const message = take();
        interrupted = false;
        try {
          traceStream('turn.begin');
          await runTurn(message);
          if (interrupted && argv.protocol) {
            throw new Error('Turn interrupted');
          }
        } catch (error) {
          hasError = true;
          handler.output({
            type: 'error',
            timestamp: Date.now(),
            sessionID,
            interrupted,
            message: errorText(error),
            error: errorText(error),
          });
        } finally {
          await waitForOutput();
          handler.finish?.(pending[0]);
          traceStream('turn.finish');
        }
      }
      busy = false;
      if (ended) {
        done.resolve();
      }
    }

    function consume(message) {
      if (stop) {
        return;
      }
      if (message.kind === 'clear_queue') {
        const cleared = { steering: [], followUp: [] };
        for (const item of pending) {
          cleared[item.steer ? 'steering' : 'followUp'].push(item.message);
        }
        pending.length = 0;
        queuedLength = 0;
        handler.acknowledge?.(message.parsed, cleared);
        outputConsumedInput({ message, jsonStandard, sessionID, compactJson });
        return;
      }
      if (message.kind === 'interrupt') {
        interrupted = busy;
        SessionPrompt.cancel(sessionID);
      } else if (message.kind === 'permission_response') {
        Permission.respond({
          sessionID,
          permissionID: message.permissionID,
          response: message.response,
        });
      } else {
        if (message.kind === 'system') {
          system = message.system;
        } else {
          const length = message.raw?.length ?? message.message?.length ?? 0;
          if (
            pending.length >= 256 ||
            queuedLength + length > 32 * 1024 * 1024
          ) {
            throw new Error('Input queue full. Wait for a turn to finish.');
          }
          const request = prepare(message);
          const steer =
            !!argv.protocol &&
            (message.inputType === 'steer' ||
              message.inputType === 'turn/steer' ||
              message.parsed?.streamingBehavior === 'steer');
          handler.acknowledge?.(
            message.parsed,
            busy || message.inputType !== 'prompt' ? 'queued' : 'started'
          );
          const next = {
            ...message,
            length,
            steer,
            request,
          };
          queuedLength += length;
          if (steer) {
            const index = pending.findIndex((item) => !item.steer);
            pending.splice(index < 0 ? pending.length : index, 0, next);
          } else {
            pending.push(next);
          }
          if (!busy) {
            void drain().catch(done.reject);
          }
          return;
        }
      }
      handler.acknowledge?.(message.parsed);
      outputConsumedInput({ message, jsonStandard, sessionID, compactJson });
    }

    signalHandler = () => {
      outputStatus(
        { type: 'status', message: 'Received SIGINT. Shutting down...' },
        compactJson
      );
      stop = true;
      interrupted = busy;
      pending.length = 0;
      SessionPrompt.cancel(sessionID);
      end();
    };
    process.once('SIGINT', signalHandler);
    const parseFrame = argv.protocol
      ? (line) =>
          parseProtocolInput(
            line,
            inputFormat,
            argv.interactive !== false && inputFormat === 'text'
          )
      : undefined;
    if (argv.prompt !== undefined) {
      consume({ message: argv.prompt });
      end();
    } else {
      reader = createContinuousStdinReader({
        retain: false,
        timeout: argv['stdin-stream-timeout'],
        parseFrame,
        inputFormat,
        interactive: argv.interactive !== false,
        autoMerge: argv['auto-merge-queued-messages'] !== false,
        onMessage(message) {
          if (ended) {
            return;
          }
          consume(message);
          if (
            argv['always-accept-stdin'] === false &&
            message.kind === 'message'
          ) {
            end();
            process.stdin.pause();
          }
        },
        onError: (error, line, frame) => {
          if (handler.reject?.(frame, error)) {
            hasError = true;
            return;
          }
          outputInputParseError(error, line, compactJson);
        },
        onEnd: end,
      });
    }
    await done.promise;
    await waitForOutput();
  } finally {
    if (signalHandler) {
      process.removeListener('SIGINT', signalHandler);
    }
    reader?.stop();
    unsub?.();
    server?.stop();
    await Instance.dispose();
  }
}
