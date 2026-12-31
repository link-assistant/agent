import { config } from '../config/config';
import { Global } from '../global';
import { Log } from '../util/log';
import { createVerboseFetch } from '../util/verbose-fetch';
import path from 'path';
import z from 'zod';
import { data } from './models-macro';

export namespace ModelsDev {
  const log = Log.create({ service: 'models.dev' });
  const verboseFetch = createVerboseFetch(fetch, {
    caller: 'models.dev',
    // models.dev/api.json response can be 200KB+; logging the full body
    // crashes the subprocess in CI (#239). Keep preview small.
    responseBodyMaxChars: 2000,
  });
  const filepath = path.join(Global.Path.cache, 'models.json');

  export const Model = z
    .object({
      id: z.string(),
      name: z.string(),
      release_date: z.string(),
      attachment: z.boolean(),
      reasoning: z.boolean(),
      temperature: z.boolean(),
      tool_call: z.boolean(),
      structured_output: z.boolean().optional(),
      cost: z.object({
        input: z.number(),
        output: z.number(),
        cache_read: z.number().optional(),
        cache_write: z.number().optional(),
        context_over_200k: z
          .object({
            input: z.number(),
            output: z.number(),
            cache_read: z.number().optional(),
            cache_write: z.number().optional(),
          })
          .optional(),
      }),
      limit: z.object({
        context: z.number(),
        output: z.number(),
      }),
      unlimited: z
        .boolean()
        .optional()
        .describe(
          'Model has no context limit. Compaction and session summarization are skipped for it. Also set by writing `limit.context: null` in a provider model override.'
        ),
      modalities: z
        .object({
          input: z.array(z.enum(['text', 'audio', 'image', 'video', 'pdf'])),
          output: z.array(z.enum(['text', 'audio', 'image', 'video', 'pdf'])),
        })
        .optional(),
      experimental: z.boolean().optional(),
      status: z.enum(['alpha', 'beta', 'deprecated']).optional(),
      options: z.record(z.string(), z.any()),
      headers: z.record(z.string(), z.string()).optional(),
      provider: z
        .object({
          npm: z.string().optional(),
          api: z.string().optional(),
          shape: z.enum(['responses', 'completions']).optional(),
        })
        .optional()
        .describe(
          'Per-model SDK override from models.dev: package, base URL (may contain ${ENV} placeholders) and API shape.'
        ),
    })
    .meta({
      ref: 'Model',
    });
  export type Model = z.infer<typeof Model>;

  /**
   * Whether a model declares that it has no context window to run out of.
   *
   * An operator states this per model in the config, either as
   * `"unlimited": true` or as `"limit": { "context": null }` — the two are
   * normalized to the same flag when the config is merged into the model
   * database.
   *
   * Compaction and session summarization both exist to keep a conversation
   * inside a context window. For a model without one they have no work to do,
   * so they are skipped instead of spending a secondary API call per turn.
   *
   * @see https://github.com/link-assistant/agent/issues/307
   */
  export function hasUnlimitedContext(
    model: { unlimited?: boolean } | undefined | null
  ): boolean {
    return model?.unlimited === true;
  }

  export const Provider = z
    .object({
      api: z.string().optional(),
      name: z.string(),
      env: z.array(z.string()),
      id: z.string(),
      npm: z.string().optional(),
      doc: z.string().optional(),
      models: z.record(z.string(), Model),
    })
    .meta({
      ref: 'Provider',
    });

  export type Provider = z.infer<typeof Provider>;

  /**
   * Cache staleness threshold in milliseconds (1 hour).
   * If the cache is older than this, we await the refresh before using the data.
   */
  const CACHE_STALE_THRESHOLD_MS = 60 * 60 * 1000;

  /**
   * Get the models database, refreshing from models.dev if needed.
   *
   * This function handles cache staleness properly:
   * - If cache doesn't exist: await refresh to ensure fresh data
   * - If cache is stale (> 1 hour old): await refresh to ensure up-to-date models
   * - If cache is fresh: trigger background refresh but use cached data immediately
   *
   * This prevents ProviderModelNotFoundError when:
   * - User runs agent for the first time (no cache)
   * - User has outdated cache missing new models like glm-5-free
   *
   * @see https://github.com/link-assistant/agent/issues/175
   */
  export async function get() {
    const file = Bun.file(filepath);

    // An explicit local catalogue is authoritative, including in offline tests.
    const local = Bun.env.MODELS_DEV_API_JSON;
    if (local && (await Bun.file(local).exists())) {
      return (await Bun.file(local).json()) as Record<string, Provider>;
    }
    if (config.dryRun) {
      // The echo provider is registered locally. A cold cache must not turn
      // an offline dry run into two network requests.
      return (await file.json().catch(() => ({}))) as Record<string, Provider>;
    }

    // Check if cache exists and get its modification time
    const exists = await file.exists();

    if (!exists) {
      // No cache - must await refresh to get initial data
      log.info(() => ({
        message: 'no cache found, awaiting refresh',
        path: filepath,
      }));
      await refresh();
    } else {
      // Check if cache is stale
      const stats = await file.stat().catch(() => null);
      const mtime = stats?.mtime?.getTime() ?? 0;
      const isStale = Date.now() - mtime > CACHE_STALE_THRESHOLD_MS;

      if (isStale) {
        // Stale cache - await refresh to get updated model list
        log.info(() => ({
          message: 'cache is stale, awaiting refresh',
          path: filepath,
          age: Date.now() - mtime,
          threshold: CACHE_STALE_THRESHOLD_MS,
        }));
        await refresh();
      } else {
        // Fresh cache - trigger background refresh but don't wait
        log.info(() => ({
          message: 'cache is fresh, triggering background refresh',
          path: filepath,
          age: Date.now() - mtime,
        }));
        refresh();
      }
    }

    // Now read the cache file
    const result = await file.json().catch(() => {});
    if (result) return result as Record<string, Provider>;

    // Fallback to bundled data if cache read failed
    // This is expected behavior when the cache is unavailable or corrupted
    // Using info level since bundled data is a valid fallback mechanism
    // @see https://github.com/link-assistant/agent/issues/177
    log.info(() => ({
      message: 'cache unavailable, using bundled data',
      path: filepath,
    }));
    const json = await data();
    return JSON.parse(json) as Record<string, Provider>;
  }

  export async function refresh() {
    const file = Bun.file(filepath);
    log.info(() => ({ message: 'refreshing', file }));
    const result = await verboseFetch('https://models.dev/api.json', {
      headers: {
        'User-Agent': 'agent-cli/1.0.0',
      },
      signal: AbortSignal.timeout(10 * 1000),
    }).catch((e) => {
      log.error(() => ({
        message: 'Failed to fetch models.dev',
        error: e,
      }));
    });
    if (result && result.ok) await Bun.write(file, await result.text());
  }
}

setInterval(() => ModelsDev.refresh(), 60 * 1000 * 60).unref();
