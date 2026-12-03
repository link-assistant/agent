/**
 * Continuous stdin mode for the Agent CLI.
 * Keeps the session alive and processes messages as they arrive.
 */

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
import { createVerboseFetch } from '../util/verbose-fetch.ts';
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

/**
 * Run server mode with continuous stdin input
 * Keeps the session alive and processes messages as they arrive
 */
export async function runContinuousServerMode(
  argv,
  providerID,
  modelID,
  systemMessage,
  appendSystemMessage,
  jsonStandard,
  compactionModel,
  temperature,
  structuredOutput
) {
  // Check both CLI flag and environment variable for compact JSON mode
  const compactJson = argv['compact-json'] === true || config.compactJson;
  const inputFormat = getInputFormat(argv);
  const isInteractive = argv.interactive !== false;
  const autoMerge =
    inputFormat === 'stream-json'
      ? false
      : argv['auto-merge-queued-messages'] !== false;

  // Start server like OpenCode does
  const server = Server.listen({ port: 0, hostname: '127.0.0.1' });
  let unsub = null;
  let stdinReader = null;

  try {
    // Check if we should resume an existing session
    const resumeInfo = await resolveResumeSession(argv, compactJson);

    let sessionID;

    if (resumeInfo) {
      // Use the resumed/forked session
      sessionID = resumeInfo.sessionID;
    } else {
      // Create a new session
      const localVerboseFetch = createVerboseFetch(fetch, {
        caller: 'continuous-mode',
      });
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

    // Track if we're currently processing a message
    let isProcessing = false;
    const pendingMessages = [];
    let currentSystemMessage = systemMessage;
    const currentAppendSystemMessage = appendSystemMessage;

    // Process messages from the queue
    const processMessage = async (message) => {
      if (message.kind === 'interrupt') {
        SessionPrompt.cancel(sessionID);
        outputConsumedInput({ message, jsonStandard, sessionID, compactJson });
        return;
      }

      if (message.kind === 'system') {
        currentSystemMessage = message.system;
        outputConsumedInput({ message, jsonStandard, sessionID, compactJson });
        return;
      }

      // Permission approval reply (issue #271). Resolve a pending tool
      // permission request without interrupting the in-flight turn — this must
      // bypass the `isProcessing` queue, since the turn is blocked waiting for it.
      if (message.kind === 'permission_response') {
        Permission.respond({
          sessionID,
          permissionID: message.permissionID,
          response: message.response,
        });
        outputConsumedInput({ message, jsonStandard, sessionID, compactJson });
        return;
      }

      if (isProcessing) {
        pendingMessages.push(message);
        return;
      }

      isProcessing = true;

      // Output input confirmation in JSON format
      outputConsumedInput({ message, jsonStandard, sessionID, compactJson });

      const messageText = message.message ?? 'hi';
      const parts = [{ type: 'text', text: messageText }];

      // Create a promise to wait for this message to complete
      // `stopIdleWait` ends the wait when the prompt settles without ever
      // going idle (it can throw before the loop starts); otherwise the
      // subscription leaked and the input queue hung (issue #335).
      let stopIdleWait = () => {};
      const messagePromise = new Promise((resolve) => {
        const checkIdle = Bus.subscribeAll((event) => {
          if (
            event.type === 'session.idle' &&
            event.properties.sessionID === sessionID
          ) {
            checkIdle();
            resolve();
          }
        });
        stopIdleWait = () => {
          checkIdle();
          resolve();
        };
      });

      // Send message
      const requestPromise = fetch(
        `http://${server.hostname}:${server.port}/session/${sessionID}/message`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parts,
            model: { providerID, modelID },
            compactionModel,
            system: currentSystemMessage,
            appendSystem: currentAppendSystemMessage,
            temperature,
            structuredOutput,
          }),
        }
      )
        // Read the reply to the end: it completes only after the prompt has
        // returned (and released the connection), successful or not.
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

      // See the direct-mode comment below: the request rejection must be
      // observed before the process can exit (#290). `session.idle` is
      // published before the reply is written, so once the reply is complete
      // the idle wait can stop.
      await requestPromise;
      stopIdleWait();
      await messagePromise;
      isProcessing = false;

      // Process next pending message if any
      if (pendingMessages.length > 0) {
        const nextMessage = pendingMessages.shift();
        processMessage(nextMessage);
      }
    };

    // Subscribe to all bus events and output in selected format
    unsub = Bus.subscribeAll((event) => {
      outputBusEvent({
        event,
        sessionID,
        eventHandler,
        onError: () => {
          hasError = true;
        },
      });
    });

    // Create continuous stdin reader
    stdinReader = createContinuousStdinReader({
      interactive: inputFormat === 'stream-json' ? false : isInteractive,
      autoMerge,
      inputFormat,
      onMessage: (message) => {
        processMessage(message);
      },
      onError: (error, line) => {
        outputInputParseError(error, line, compactJson);
      },
    });

    // Wait for stdin to end (EOF or close)
    await new Promise((resolve) => {
      let resolved = false;
      const safeResolve = () => {
        if (!resolved) {
          resolved = true;
          resolve();
        }
      };

      const checkRunning = setInterval(() => {
        if (!stdinReader.isRunning()) {
          clearInterval(checkRunning);
          // Wait for any pending messages to complete
          const waitForPending = () => {
            if (!isProcessing && pendingMessages.length === 0) {
              safeResolve();
            } else {
              // Use .unref() to prevent keeping the event loop alive (#213)
              setTimeout(waitForPending, 100).unref();
            }
          };
          waitForPending();
        }
      }, 100);
      // Allow process to exit naturally when no other work remains
      checkRunning.unref();

      // Handle SIGINT — use 'once' to avoid accumulating handlers (#213)
      const sigintHandler = () => {
        outputStatus(
          {
            type: 'status',
            message: 'Received SIGINT. Shutting down...',
          },
          compactJson
        );
        clearInterval(checkRunning);
        safeResolve();
      };
      process.once('SIGINT', sigintHandler);
    });
  } finally {
    if (stdinReader) {
      stdinReader.stop();
    }
    if (unsub) {
      unsub();
    }
    server.stop();
    await Instance.dispose();
  }
}

/**
 * Run direct mode with continuous stdin input
 * Keeps the session alive and processes messages as they arrive
 */
export async function runContinuousDirectMode(
  argv,
  providerID,
  modelID,
  systemMessage,
  appendSystemMessage,
  jsonStandard,
  compactionModel,
  temperature,
  structuredOutput
) {
  // Check both CLI flag and environment variable for compact JSON mode
  const compactJson = argv['compact-json'] === true || config.compactJson;
  const inputFormat = getInputFormat(argv);
  const isInteractive = argv.interactive !== false;
  const autoMerge =
    inputFormat === 'stream-json'
      ? false
      : argv['auto-merge-queued-messages'] !== false;

  let unsub = null;
  let stdinReader = null;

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

    // Track if we're currently processing a message
    let isProcessing = false;
    const pendingMessages = [];
    let currentSystemMessage = systemMessage;
    const currentAppendSystemMessage = appendSystemMessage;

    // Process messages from the queue
    const processMessage = async (message) => {
      if (message.kind === 'interrupt') {
        SessionPrompt.cancel(sessionID);
        outputConsumedInput({ message, jsonStandard, sessionID, compactJson });
        return;
      }

      if (message.kind === 'system') {
        currentSystemMessage = message.system;
        outputConsumedInput({ message, jsonStandard, sessionID, compactJson });
        return;
      }

      // Permission approval reply (issue #271). Resolve a pending tool
      // permission request without interrupting the in-flight turn — this must
      // bypass the `isProcessing` queue, since the turn is blocked waiting for it.
      if (message.kind === 'permission_response') {
        Permission.respond({
          sessionID,
          permissionID: message.permissionID,
          response: message.response,
        });
        outputConsumedInput({ message, jsonStandard, sessionID, compactJson });
        return;
      }

      if (isProcessing) {
        pendingMessages.push(message);
        return;
      }

      isProcessing = true;

      // Output input confirmation in JSON format
      outputConsumedInput({ message, jsonStandard, sessionID, compactJson });

      const messageText = message.message ?? 'hi';
      const parts = [{ type: 'text', text: messageText }];

      // Create a promise to wait for this message to complete
      // `stopIdleWait` ends the wait when the prompt settles without ever
      // going idle (it can throw before the loop starts); otherwise the
      // subscription leaked and the input queue hung (issue #335).
      let stopIdleWait = () => {};
      const messagePromise = new Promise((resolve) => {
        const checkIdle = Bus.subscribeAll((event) => {
          if (
            event.type === 'session.idle' &&
            event.properties.sessionID === sessionID
          ) {
            checkIdle();
            resolve();
          }
        });
        stopIdleWait = () => {
          checkIdle();
          resolve();
        };
      });

      // Send message directly
      const promptPromise = SessionPrompt.prompt({
        sessionID,
        parts,
        model: { providerID, modelID },
        compactionModel,
        system: currentSystemMessage,
        appendSystem: currentAppendSystemMessage,
        temperature,
        structuredOutput,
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

      // Await BOTH the idle event and the prompt promise. A fatal failure
      // publishes `session.idle` while unwinding, so waiting only on the idle
      // event let the process exit before the rejection handler above ran —
      // no error record, exit code 0 (#290).
      // `session.idle` is published synchronously before `prompt` settles,
      // so after it settles the idle wait can stop.
      await promptPromise;
      stopIdleWait();
      await messagePromise;
      isProcessing = false;

      // Process next pending message if any
      if (pendingMessages.length > 0) {
        const nextMessage = pendingMessages.shift();
        processMessage(nextMessage);
      }
    };

    // Subscribe to all bus events and output in selected format
    unsub = Bus.subscribeAll((event) => {
      outputBusEvent({
        event,
        sessionID,
        eventHandler,
        onError: () => {
          hasError = true;
        },
      });
    });

    // Create continuous stdin reader
    stdinReader = createContinuousStdinReader({
      interactive: inputFormat === 'stream-json' ? false : isInteractive,
      autoMerge,
      inputFormat,
      onMessage: (message) => {
        processMessage(message);
      },
      onError: (error, line) => {
        outputInputParseError(error, line, compactJson);
      },
    });

    // Wait for stdin to end (EOF or close)
    await new Promise((resolve) => {
      let resolved = false;
      const safeResolve = () => {
        if (!resolved) {
          resolved = true;
          resolve();
        }
      };

      const checkRunning = setInterval(() => {
        if (!stdinReader.isRunning()) {
          clearInterval(checkRunning);
          // Wait for any pending messages to complete
          const waitForPending = () => {
            if (!isProcessing && pendingMessages.length === 0) {
              safeResolve();
            } else {
              // Use .unref() to prevent keeping the event loop alive (#213)
              setTimeout(waitForPending, 100).unref();
            }
          };
          waitForPending();
        }
      }, 100);
      // Allow process to exit naturally when no other work remains
      checkRunning.unref();

      // Handle SIGINT — use 'once' to avoid accumulating handlers (#213)
      const sigintHandler = () => {
        outputStatus(
          {
            type: 'status',
            message: 'Received SIGINT. Shutting down...',
          },
          compactJson
        );
        clearInterval(checkRunning);
        safeResolve();
      };
      process.once('SIGINT', sigintHandler);
    });
  } finally {
    if (stdinReader) {
      stdinReader.stop();
    }
    if (unsub) {
      unsub();
    }
    await Instance.dispose();
  }
}
