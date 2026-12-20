import { Log } from '../util/log';
import { config, isVerbose } from '../config/config';
import { isUnreachableNetworkError } from '../util/network-error';

/**
 * Custom fetch wrapper that handles rate limits (HTTP 429) and server errors (HTTP 5xx)
 * using time-based retry logic.
 *
 * This wrapper intercepts 429 and 5xx responses at the HTTP level before the AI SDK's
 * internal retry mechanism can interfere. It respects:
 * - retry-after headers (both seconds and HTTP date formats)
 * - retry-after-ms header for millisecond precision
 * - LINK_ASSISTANT_AGENT_RETRY_TIMEOUT for global time-based retry limit
 * - LINK_ASSISTANT_AGENT_MAX_RETRY_DELAY for maximum single retry wait time
 *
 * Problem solved:
 * The AI SDK's internal retry uses a fixed count (default 3 attempts) and ignores
 * retry-after headers. When providers return long retry-after values (e.g., 64 minutes),
 * the SDK exhausts its retries before the agent can properly wait.
 * Additionally, server errors (500, 502, 503) from providers like OpenCode API were not
 * retried, causing compaction cycles to be lost silently.
 *
 * Solution:
 * By wrapping fetch, we handle rate limits and server errors at the HTTP layer with
 * time-based retries, ensuring the agent's 7-week global timeout is respected.
 *
 * Important: Rate limit waits use ISOLATED AbortControllers that are NOT subject to
 * provider/stream timeouts. This prevents long rate limit waits (e.g., 15 hours) from
 * being aborted by short provider timeouts (e.g., 5 minutes).
 *
 * @see https://github.com/link-assistant/agent/issues/167
 * @see https://github.com/link-assistant/agent/issues/183
 * @see https://github.com/link-assistant/agent/issues/231
 * @see https://github.com/vercel/ai/issues/12585
 */

export namespace RetryFetch {
  const log = Log.create({ service: 'retry-fetch' });

  // Retry configuration constants matching SessionRetry
  const RETRY_INITIAL_DELAY = 2000;
  const RETRY_BACKOFF_FACTOR = 2;
  const RETRY_MAX_DELAY_NO_HEADERS = 30_000;

  // Maximum number of retries for server errors (5xx) — unlike rate limits (429)
  // which retry indefinitely within the global timeout, server errors use a fixed
  // retry count to avoid retrying permanently broken endpoints (#231)
  const SERVER_ERROR_MAX_RETRIES = 3;

  /**
   * Check if an HTTP status code is a retryable server error.
   * Retries on 500 (Internal Server Error), 502 (Bad Gateway), and 503 (Service Unavailable).
   * @see https://github.com/link-assistant/agent/issues/231
   */
  function isRetryableServerError(status: number): boolean {
    return status === 500 || status === 502 || status === 503;
  }

  // Minimum retry interval to prevent rapid retries (default: 30 seconds)
  // Can be configured via AGENT_MIN_RETRY_INTERVAL env var
  function getMinRetryInterval(): number {
    return config.minRetryInterval * 1000;
  }

  /**
   * Add jitter to a delay value to prevent thundering herd.
   * Adds 0-10% random variation to the delay.
   */
  function addJitter(delay: number): number {
    const jitter = Math.random() * 0.1 * delay;
    return Math.round(delay + jitter);
  }

  /**
   * Parse retry-after value from response headers and return delay in milliseconds.
   * Returns null if no valid retry-after header is found.
   */
  function parseRetryAfterHeader(headers: Headers): number | null {
    // Check for retry-after-ms header first (milliseconds)
    const retryAfterMs = headers.get('retry-after-ms');
    if (retryAfterMs) {
      const parsedMs = Number.parseFloat(retryAfterMs);
      if (!Number.isNaN(parsedMs) && parsedMs > 0) {
        log.info(() => ({
          message: 'parsed retry-after-ms header',
          headerValue: parsedMs,
        }));
        return parsedMs;
      }
    }

    // Check for retry-after header (seconds or HTTP date)
    const retryAfter = headers.get('retry-after');
    if (retryAfter) {
      const parsedSeconds = Number.parseFloat(retryAfter);
      if (!Number.isNaN(parsedSeconds) && parsedSeconds > 0) {
        const delayMs = Math.ceil(parsedSeconds * 1000);
        log.info(() => ({
          message: 'parsed retry-after header (seconds)',
          headerValue: parsedSeconds,
          delayMs,
        }));
        return delayMs;
      }
      // Try parsing as HTTP date format
      const parsed = Date.parse(retryAfter) - Date.now();
      if (!Number.isNaN(parsed) && parsed > 0) {
        log.info(() => ({
          message: 'parsed retry-after header (date)',
          headerValue: retryAfter,
          delayMs: parsed,
        }));
        return Math.ceil(parsed);
      }
    }

    return null;
  }

  /**
   * Calculate retry delay based on headers and attempt number.
   * Returns null if retry-after exceeds the global retry timeout.
   */
  function calculateRetryDelay(
    headers: Headers,
    attempt: number,
    maxRetryTimeout: number,
    maxBackoffDelay: number
  ): number | null {
    const retryAfterMs = parseRetryAfterHeader(headers);
    const minInterval = getMinRetryInterval();

    if (retryAfterMs !== null) {
      // Check if retry-after exceeds the maximum retry timeout
      if (retryAfterMs > maxRetryTimeout) {
        log.error(() => ({
          message:
            'retry-after exceeds maximum retry timeout, will not retry at fetch level',
          retryAfterMs,
          maxRetryTimeout,
          retryAfterHours: (retryAfterMs / 1000 / 3600).toFixed(2),
          maxRetryTimeoutHours: (maxRetryTimeout / 1000 / 3600).toFixed(2),
        }));
        return null;
      }

      // Use exact retry-after time, but ensure minimum interval
      const delay = Math.max(retryAfterMs, minInterval);
      log.info(() => ({
        message: 'using retry-after value',
        retryAfterMs,
        delayMs: delay,
        minIntervalMs: minInterval,
      }));
      return addJitter(delay);
    }

    // No retry-after header - use exponential backoff
    const backoffDelay = Math.min(
      RETRY_INITIAL_DELAY * Math.pow(RETRY_BACKOFF_FACTOR, attempt - 1),
      maxBackoffDelay
    );
    const delay = Math.max(backoffDelay, minInterval);
    log.info(() => ({
      message: 'no retry-after header, using exponential backoff',
      attempt,
      backoffDelayMs: backoffDelay,
      delayMs: delay,
      minIntervalMs: minInterval,
      maxBackoffDelayMs: maxBackoffDelay,
    }));
    return addJitter(delay);
  }

  /**
   * Sleep for the specified duration, but respect abort signals.
   * Properly cleans up event listeners to prevent memory leaks.
   */
  async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      // Check if already aborted before starting
      if (signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }

      // The timer is deliberately NOT unref'd. Every caller awaits this
      // promise, so an unref'd timer is the only pending work while a retry
      // wait is in flight: the runtime is then free to stop waiting on it,
      // which drops the retry instead of performing it. On Bun for Windows
      // this showed up as `tests/retry-fetch.ts > retries on 429 and succeeds
      // on second attempt` never resuming, burning the whole job timeout.
      // See https://github.com/link-assistant/agent/issues/287.
      // The abort path below clears the timer, so a cancelled wait still lets
      // the process exit immediately (the concern behind #213).
      const timeout = setTimeout(resolve, ms);

      if (signal) {
        const abortHandler = () => {
          clearTimeout(timeout);
          reject(new DOMException('Aborted', 'AbortError'));
        };

        signal.addEventListener('abort', abortHandler, { once: true });

        // Clean up the listener when the timeout completes normally
        // This prevents memory leaks on long-running processes
        const originalResolve = resolve;
        // eslint-disable-next-line no-param-reassign
        resolve = (value) => {
          signal.removeEventListener('abort', abortHandler);
          originalResolve(value);
        };
      }
    });
  }

  /**
   * Create an isolated AbortController for rate limit waits.
   *
   * This controller is NOT connected to the request's AbortSignal, so it won't be
   * affected by provider timeouts (default 5 minutes) or stream timeouts.
   * It only respects the global LINK_ASSISTANT_AGENT_RETRY_TIMEOUT.
   *
   * However, it DOES check the user's abort signal periodically (every 10 seconds)
   * to allow user cancellation during long rate limit waits.
   *
   * This solves issue #183 where long rate limit waits (e.g., 15 hours) were being
   * aborted by the provider timeout (5 minutes).
   *
   * @param remainingTimeout Maximum time allowed for this wait (ms)
   * @param userSignal Optional user abort signal to check periodically
   * @returns An object with the signal and a cleanup function
   * @see https://github.com/link-assistant/agent/issues/183
   */
  function createIsolatedRateLimitSignal(
    remainingTimeout: number,
    userSignal?: AbortSignal
  ): {
    signal: AbortSignal;
    cleanup: () => void;
  } {
    const controller = new AbortController();
    const timers: NodeJS.Timeout[] = [];

    // Set a timeout based on the global LINK_ASSISTANT_AGENT_RETRY_TIMEOUT (not provider timeout)
    const globalTimeoutId = setTimeout(() => {
      controller.abort(
        new DOMException(
          'Rate limit wait exceeded global timeout',
          'TimeoutError'
        )
      );
    }, remainingTimeout);
    // Prevent timer from keeping event loop alive after cleanup (#213)
    if (globalTimeoutId.unref) globalTimeoutId.unref();
    timers.push(globalTimeoutId);

    // Periodically check if user canceled (every 10 seconds)
    // This allows user cancellation during long rate limit waits
    // without being affected by provider timeouts
    if (userSignal) {
      const checkUserCancellation = () => {
        if (userSignal.aborted) {
          controller.abort(
            new DOMException(
              'User canceled during rate limit wait',
              'AbortError'
            )
          );
        }
      };

      // Check immediately and then every 10 seconds
      checkUserCancellation();
      const intervalId = setInterval(checkUserCancellation, 10_000);
      // Prevent interval from keeping event loop alive after cleanup (#213)
      if ((intervalId as any).unref) (intervalId as any).unref();
      timers.push(intervalId as unknown as NodeJS.Timeout);
    }

    return {
      signal: controller.signal,
      cleanup: () => {
        for (const timer of timers) {
          clearTimeout(timer);
          clearInterval(timer as unknown as NodeJS.Timeout);
        }
      },
    };
  }

  /**
   * Check if an error is retryable (network issues, temporary failures).
   */
  function isRetryableError(error: unknown): boolean {
    if (!(error instanceof Error)) return false;

    // Connection refused / host not found is not transient — nothing will
    // start listening as a side effect of retrying, so do not burn the
    // (default 7 day) retry budget on it.
    // See: https://github.com/link-assistant/agent/issues/290
    if (isUnreachableNetworkError(error)) return false;

    // Socket/connection errors (Bun has known timeout issues)
    // See: https://github.com/oven-sh/bun/issues/14439
    if (
      error.message.includes('ConnectionClosed') ||
      error.message.includes('ECONNRESET') ||
      error.message.includes('socket') ||
      error.message.includes('connection')
    ) {
      return true;
    }

    return false;
  }

  // Bun also accepts streams and async iterators as fetch bodies. Only
  // reuse init bodies that fetch can serialize independently on each call.
  function reusableBody(body: RequestInit['body']): boolean {
    return (
      body == null ||
      typeof body === 'string' ||
      body instanceof Blob ||
      body instanceof FormData ||
      body instanceof URLSearchParams ||
      body instanceof ArrayBuffer ||
      ArrayBuffer.isView(body)
    );
  }

  // Request.body is a ReadableStream even for a string. In Bun, a clone
  // backed by buffered bytes can supply a chunk synchronously. A tee of a
  // streaming upload cannot. Probe one chunk on a disposable branch and
  // cancel it immediately, without buffering the upload or waiting for it.
  function hasBufferedBody(request: Request): boolean {
    const reader = request.clone().body?.getReader();
    if (!reader) return true;
    const read = reader.read();
    const buffered = Bun.peek.status(read) === 'fulfilled';
    read.catch(() => {});
    reader.cancel().catch(() => {});
    return buffered;
  }

  export type RetryFetchOptions = {
    /**
     * Original fetch function to wrap. Defaults to global fetch.
     */
    baseFetch?: typeof fetch;

    /**
     * Session ID for logging purposes.
     */
    sessionID?: string;
  };

  /**
   * Create a fetch function that handles rate limits and server errors with retry logic.
   *
   * This wrapper:
   * 1. Intercepts HTTP 429 (rate limit) responses — retries with retry-after headers
   * 2. Intercepts HTTP 500/502/503 (server error) responses — retries up to SERVER_ERROR_MAX_RETRIES
   * 3. Parses retry-after headers for 429 responses
   * 4. Uses exponential backoff for server errors and network errors
   * 5. Respects global LINK_ASSISTANT_AGENT_RETRY_TIMEOUT for all retries
   *
   * If retry-after exceeds LINK_ASSISTANT_AGENT_RETRY_TIMEOUT, the original 429 response is returned
   * to let higher-level error handling take over.
   *
   * @param options Configuration options
   * @returns A fetch function with rate limit and server error retry handling
   */
  export function create(options: RetryFetchOptions = {}): typeof fetch {
    const baseFetch = options.baseFetch ?? fetch;
    const sessionID = options.sessionID ?? 'unknown';

    return async function retryFetch(
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> {
      let attempt = 0;
      const startTime = Date.now();
      const maxRetryTimeout = config.retryTimeout * 1000;
      const maxBackoffDelay = config.maxRetryDelay * 1000;

      // Keep the source untouched. Prepare the next request before sleeping
      // or dropping a response so a clone failure preserves the real failure.
      let current = input;
      function prepareAttempt(): boolean {
        if (!reusableBody(init?.body)) return false;
        if (!(input instanceof Request)) return true;
        try {
          if (init?.body != null) {
            current = new Request(input, { body: init.body });
          } else {
            if (attempt === 0 && !hasBufferedBody(input)) return false;
            current = input.clone();
          }
          return true;
        } catch {
          // A locked, disturbed or otherwise unclonable input is single-use.
          return false;
        }
      }

      const replayable = prepareAttempt();
      while (true) {
        attempt++;
        let response: Response;

        try {
          if (isVerbose()) {
            log.debug('dispatching fetch', {
              attempt,
              inputType:
                current instanceof Request
                  ? 'Request'
                  : typeof current === 'string'
                    ? 'string'
                    : 'URL',
              bodyUsed: current instanceof Request ? current.bodyUsed : null,
            });
          }
          response = await baseFetch(current, init);
        } catch (error) {
          // Check if it's a retryable network error
          if (replayable && isRetryableError(error)) {
            const elapsed = Date.now() - startTime;
            if (elapsed >= maxRetryTimeout) {
              log.warn(() => ({
                message:
                  'network error retry timeout exceeded, re-throwing error',
                sessionID,
                elapsedMs: elapsed,
                maxRetryTimeoutMs: maxRetryTimeout,
                error: (error as Error).message,
              }));
              throw error;
            }

            if (!prepareAttempt()) throw error;

            // Use exponential backoff for network errors
            const delay = Math.min(
              2000 * Math.pow(2, attempt - 1),
              maxBackoffDelay
            );
            log.info(() => ({
              message: 'network error, retrying',
              sessionID,
              attempt,
              delayMs: delay,
              error: (error as Error).message,
            }));
            await sleep(delay, init?.signal ?? undefined);
            continue;
          }
          throw error;
        }

        if (!replayable) return response;

        // Handle retryable server errors (500, 502, 503) with limited retries (#231)
        // Unlike rate limits (429) which retry indefinitely within timeout,
        // server errors use a fixed count to avoid retrying broken endpoints.
        if (isRetryableServerError(response.status)) {
          if (attempt > SERVER_ERROR_MAX_RETRIES) {
            // Read response body for diagnostics before returning (#231)
            // This ensures the actual server error is visible in logs,
            // preventing misleading downstream errors like "input_tokens undefined"
            let errorBody = '';
            try {
              errorBody = await response.clone().text();
            } catch {
              errorBody = '<failed to read response body>';
            }
            log.warn(() => ({
              message:
                'server error max retries exceeded, returning error response',
              sessionID,
              status: response.status,
              attempt,
              maxRetries: SERVER_ERROR_MAX_RETRIES,
              responseBody: errorBody.slice(0, 500),
            }));
            return response;
          }

          const elapsed = Date.now() - startTime;
          if (elapsed >= maxRetryTimeout) {
            let errorBody = '';
            try {
              errorBody = await response.clone().text();
            } catch {
              errorBody = '<failed to read response body>';
            }
            log.warn(() => ({
              message:
                'retry timeout exceeded for server error, returning error response',
              sessionID,
              status: response.status,
              elapsedMs: elapsed,
              maxRetryTimeoutMs: maxRetryTimeout,
              responseBody: errorBody.slice(0, 500),
            }));
            return response;
          }

          if (!prepareAttempt()) return response;

          // Use exponential backoff for server errors (no retry-after expected)
          const delay = addJitter(
            Math.min(
              RETRY_INITIAL_DELAY * Math.pow(RETRY_BACKOFF_FACTOR, attempt - 1),
              Math.min(maxBackoffDelay, RETRY_MAX_DELAY_NO_HEADERS)
            )
          );

          log.info(() => ({
            message: 'server error, will retry',
            sessionID,
            status: response.status,
            attempt,
            maxRetries: SERVER_ERROR_MAX_RETRIES,
            delayMs: delay,
          }));

          await sleep(delay, init?.signal ?? undefined);
          // The failed response is dropped: release its body and connection
          // now instead of waiting for GC (issue #335). Not awaited.
          response.body?.cancel().catch(() => {});
          continue;
        }

        // Only handle rate limit errors (429) beyond this point
        if (response.status !== 429) {
          return response;
        }

        // If retry on rate limits is disabled, return 429 immediately
        if (!config.retryOnRateLimits) {
          log.info(() => ({
            message:
              'rate limit retry disabled (--no-retry-on-rate-limits), returning 429',
            sessionID,
          }));
          return response;
        }

        // Check if we're within the global retry timeout
        const elapsed = Date.now() - startTime;
        if (elapsed >= maxRetryTimeout) {
          log.warn(() => ({
            message: 'retry timeout exceeded in fetch wrapper, returning 429',
            sessionID,
            elapsedMs: elapsed,
            maxRetryTimeoutMs: maxRetryTimeout,
          }));
          return response; // Let higher-level handling take over
        }

        // Calculate retry delay
        const delay = calculateRetryDelay(
          response.headers,
          attempt,
          maxRetryTimeout - elapsed, // Remaining time
          maxBackoffDelay
        );

        // If delay is null, retry-after exceeds timeout - return response
        if (delay === null) {
          log.warn(() => ({
            message:
              'retry-after exceeds remaining timeout, returning 429 response',
            sessionID,
            elapsedMs: elapsed,
            remainingTimeoutMs: maxRetryTimeout - elapsed,
          }));
          return response;
        }

        // Check if delay would exceed remaining timeout
        if (elapsed + delay >= maxRetryTimeout) {
          log.warn(() => ({
            message: 'delay would exceed retry timeout, returning 429 response',
            sessionID,
            elapsedMs: elapsed,
            delayMs: delay,
            maxRetryTimeoutMs: maxRetryTimeout,
          }));
          return response;
        }

        if (!prepareAttempt()) return response;

        const remainingTimeout = maxRetryTimeout - elapsed;

        log.info(() => ({
          message: 'rate limited, will retry',
          sessionID,
          attempt,
          delayMs: delay,
          delayMinutes: (delay / 1000 / 60).toFixed(2),
          delayHours: (delay / 1000 / 3600).toFixed(2),
          elapsedMs: elapsed,
          remainingTimeoutMs: remainingTimeout,
          remainingTimeoutHours: (remainingTimeout / 1000 / 3600).toFixed(2),
          isolatedSignal: true, // Indicates we're using isolated signal for this wait
        }));

        // Wait before retrying using ISOLATED signal
        // This is critical for issue #183: Rate limit waits can be hours long (e.g., 15 hours),
        // but provider timeouts are typically 5 minutes. By using an isolated AbortController
        // that only respects LINK_ASSISTANT_AGENT_RETRY_TIMEOUT, we prevent the provider timeout from
        // aborting long rate limit waits.
        //
        // The isolated signal periodically checks the user's abort signal (every 10 seconds)
        // to allow user cancellation during long waits.
        const { signal: isolatedSignal, cleanup } =
          createIsolatedRateLimitSignal(
            remainingTimeout,
            init?.signal ?? undefined
          );

        try {
          await sleep(delay, isolatedSignal);
          // Retrying: release the dropped 429 body (issue #335).
          response.body?.cancel().catch(() => {});
        } catch (sleepError) {
          // Check if the original request was aborted (user cancellation)
          // In that case, we should stop retrying
          if (init?.signal?.aborted) {
            log.info(() => ({
              message: 'rate limit wait aborted by user cancellation',
              sessionID,
            }));
            return response;
          }

          // Otherwise, it was the isolated timeout - log and return
          log.info(() => ({
            message: 'rate limit wait exceeded global timeout',
            sessionID,
            sleepError: String(sleepError),
          }));
          return response;
        } finally {
          cleanup();
        }
      }
    };
  }

  /**
   * Wrap an existing custom fetch (e.g., OAuth fetch) with retry logic.
   *
   * This allows composing multiple fetch wrappers while maintaining retry handling.
   *
   * @param customFetch The custom fetch function to wrap
   * @param options Configuration options
   * @returns A fetch function with both custom logic and retry handling
   */
  export function wrap(
    customFetch: typeof fetch,
    options: Omit<RetryFetchOptions, 'baseFetch'> = {}
  ): typeof fetch {
    return create({
      ...options,
      baseFetch: customFetch,
    });
  }
}
