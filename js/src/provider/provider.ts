import z from 'zod';
import { Config } from '../config/file-config';
import { mergeDeep, sortBy } from 'remeda';
import { NoSuchModelError, type LanguageModel, type Provider as SDK } from 'ai';
import { Log } from '../util/log';
import { ModelsDev } from './models';
import { NamedError } from '../util/error';
import { Auth } from '../auth';
import { AuthPlugins } from '../auth/plugins';
import { Instance } from '../project/instance';
import { config, isVerbose } from '../config/config';
import { getDefaultModel, getDefaultModelParts } from '../config/defaults';
import { iife } from '../util/iife';
import { OpenCodeZen } from './opencode-zen';
import { Kilo } from './kilo';
import { resolveKiloDeprecatedAlias } from './kilo-deprecation';
import { EnvTemplate } from './env-template';
import { ExtraProviders } from './extra-providers';
import { ModelDiscovery } from './model-discovery';
import { ParityLoaders } from './parity-loaders';
import {
  CUSTOM_LOADERS,
  createFormalAiProvider,
  type Source,
} from './provider-loaders';
import { getSDK } from './provider-sdk';

export namespace Provider {
  const log = Log.create({ service: 'provider' });
  /**
   * Catalog lookups — which providers are installed, which provider a short
   * model name would map to — describe candidates, not the model a run uses.
   * They are logged under their own service and never carry `providerID` /
   * `modelID` fields, which stream consumers read as the run's model identity
   * (#313). The active model is attested by the `model_resolved` event.
   */
  const registryLog = Log.create({ service: 'provider-registry' });

  /**
   * Bundled providers - these are pre-installed and imported statically
   * to avoid runtime package installation which can hang or timeout.
   *
   * When a provider's npm package is in this map, we use the pre-installed
   * version instead of dynamically installing via `bun add`.
   *
   * @see https://github.com/link-assistant/agent/issues/173
   * @see https://github.com/Kilo-Org/kilo (reference implementation)
   */
  export const state = Instance.state(async () => {
    using _ = log.time('state');
    const config = await Config.get();
    const database = await ModelsDev.get();

    const providers: {
      [providerID: string]: {
        source: Source;
        info: ModelsDev.Provider;
        getModel?: (
          sdk: any,
          modelID: string,
          options?: Record<string, any>
        ) => Promise<any>;
        sdkOptions?: ParityLoaders.LoaderResult['sdkOptions'];
        options: Record<string, any>;
        sendSessionId?: boolean;
      };
    } = {};
    const models = new Map<
      string,
      {
        providerID: string;
        modelID: string;
        info: ModelsDev.Model;
        language: LanguageModel;
        npm?: string;
      }
    >();
    const sdk = new Map<number, SDK>();
    // Maps `${provider}/${key}` to the provider’s actual model ID for custom aliases.
    const realIdByKey = new Map<string, string>();

    log.info(() => ({ message: 'init' }));

    function mergeProvider(
      id: string,
      options: Record<string, any>,
      source: Source,
      getModel?: (
        sdk: any,
        modelID: string,
        options?: Record<string, any>
      ) => Promise<any>,
      sdkOptions?: ParityLoaders.LoaderResult['sdkOptions']
    ) {
      const provider = providers[id];
      if (!provider) {
        const info = database[id];
        if (!info) return;
        // models.dev base URLs may contain `${ENV}` placeholders (#334).
        const baseURL = EnvTemplate.resolve(info.api);
        if (baseURL && !options['baseURL']) options['baseURL'] = baseURL;
        providers[id] = {
          source,
          info,
          options,
          getModel,
          sdkOptions,
        };
        return;
      }
      provider.options = mergeDeep(provider.options, options);
      provider.source = source;
      provider.getModel = getModel ?? provider.getModel;
      provider.sdkOptions = sdkOptions ?? provider.sdkOptions;
    }

    const configProviders = Object.entries(config.provider ?? {});

    // Add GitHub Copilot Enterprise provider that inherits from GitHub Copilot
    if (database['github-copilot']) {
      const githubCopilot = database['github-copilot'];
      database['github-copilot-enterprise'] = {
        ...githubCopilot,
        id: 'github-copilot-enterprise',
        name: 'GitHub Copilot Enterprise',
        // Enterprise uses a different API endpoint - will be set dynamically based on auth
        api: undefined,
      };
    }

    // Add Claude OAuth provider that inherits from Anthropic
    // This allows using Claude Code CLI OAuth credentials with the Anthropic API
    if (database['anthropic']) {
      const anthropic = database['anthropic'];
      database['claude-oauth'] = {
        ...anthropic,
        id: 'claude-oauth',
        name: 'Claude OAuth',
        // Use CLAUDE_CODE_OAUTH_TOKEN environment variable
        env: ['CLAUDE_CODE_OAUTH_TOKEN'],
      };
    }

    // Add gemini-3-pro alias for google provider
    // The actual model in Google's API is gemini-3-pro-preview, but we add gemini-3-pro as an alias for convenience
    if (database['google']?.models['gemini-3-pro-preview']) {
      const gemini3ProPreview =
        database['google'].models['gemini-3-pro-preview'];
      database['google'].models['gemini-3-pro'] = {
        ...gemini3ProPreview,
        id: 'gemini-3-pro-preview',
        name: 'Gemini 3 Pro',
      };
      realIdByKey.set('google/gemini-3-pro', 'gemini-3-pro-preview');
    }

    // Add Formal AI local OpenAI-compatible provider and selectors.
    // Formal AI serves the canonical model ID "formal-ai"; Agent also accepts
    // the scoped selector "@link-assistant/formal-ai" as a provider alias.
    database['formal-ai'] = createFormalAiProvider(
      'formal-ai',
      'Formal AI Local Server'
    );
    database['formalai'] = createFormalAiProvider(
      'formalai',
      'Formal AI Local Server'
    );
    database['@link-assistant'] = createFormalAiProvider(
      '@link-assistant',
      'Formal AI Local Server (@link-assistant alias)'
    );

    // Add link-assistant echo provider for dry-run testing
    // This synthetic provider echoes back user input without API calls
    // @see https://github.com/link-assistant/agent/issues/89
    database['link-assistant'] = {
      id: 'link-assistant',
      name: 'Link Assistant (Echo)',
      env: [], // No environment variables needed - synthetic provider
      models: {
        echo: {
          id: 'echo',
          name: 'Echo Model',
          release_date: '2024-01-01',
          attachment: false,
          reasoning: false,
          temperature: false,
          tool_call: true,
          cost: {
            input: 0,
            output: 0,
            cache_read: 0,
            cache_write: 0,
          },
          limit: {
            context: 1000000, // Virtually unlimited
            output: 100000,
          },
          modalities: {
            input: ['text'],
            output: ['text'],
          },
          options: {},
        },
      },
    };

    // Add link-assistant/cache provider for caching API responses
    // This synthetic provider caches responses and falls back to echo
    // @see https://github.com/link-assistant/agent/issues/89
    database['link-assistant/cache'] = {
      id: 'link-assistant/cache',
      name: 'Link Assistant (Cache)',
      env: [], // No environment variables needed - synthetic provider
      models: {}, // Models are dynamically created based on the provider/model syntax
    };

    // Remove withdrawn Zen entries even when models.dev has a stale cache.
    // Operator model overrides are applied below and remain authoritative.
    if (database.opencode) {
      for (const id of OpenCodeZen.DEPRECATED_FREE_MODEL_IDS) {
        delete database.opencode.models[id];
      }
      for (const id of Object.keys(OpenCodeZen.FREE_MODEL_OVERRIDES)) {
        database.opencode.models[id] = OpenCodeZen.freeModelInfo(id);
      }
    }

    // Kilo keeps its curated free aliases and gains the rest of its
    // models.dev catalogue (text models only), served through the same
    // OpenRouter-compatible endpoint (#334).
    database.kilo = {
      id: 'kilo',
      name: 'Kilo Gateway',
      npm: '@openrouter/ai-sdk-provider',
      api: 'https://api.kilo.ai/api/openrouter',
      env: ['KILO_API_KEY'],
      models: {
        ...Kilo.catalogueModels(database.kilo),
        ...structuredClone(Kilo.FREE_MODELS),
      },
    };

    // Providers models.dev does not list (gpt4free, Pollinations, local
    // servers) and packages the bundled AI SDK cannot load (#334).
    ExtraProviders.augment(database);
    ParityLoaders.patchCloudflareGateway(
      database,
      process.env,
      config.provider?.['cloudflare-ai-gateway']?.options?.['baseURL']
    );

    for (const [providerID, provider] of configProviders) {
      const existing = database[providerID];
      const parsed: ModelsDev.Provider = {
        id: providerID,
        npm: provider.npm ?? existing?.npm,
        name: provider.name ?? existing?.name ?? providerID,
        env: provider.env ?? existing?.env ?? [],
        api: provider.api ?? existing?.api,
        models: existing?.models ?? {},
      };

      for (const [modelID, model] of Object.entries(provider.models ?? {})) {
        const existing = parsed.models[model.id ?? modelID];
        const name = iife(() => {
          if (model.name) return model.name;
          if (model.id && model.id !== modelID) return modelID;
          return existing?.name ?? modelID;
        });
        const parsedModel: ModelsDev.Model = {
          id: modelID,
          name,
          release_date: model.release_date ?? existing?.release_date,
          attachment: model.attachment ?? existing?.attachment ?? false,
          reasoning: model.reasoning ?? existing?.reasoning ?? false,
          temperature: model.temperature ?? existing?.temperature ?? false,
          tool_call: model.tool_call ?? existing?.tool_call ?? true,
          structured_output:
            model.structured_output ?? existing?.structured_output,
          cost:
            !model.cost && !existing?.cost
              ? {
                  input: 0,
                  output: 0,
                  cache_read: 0,
                  cache_write: 0,
                }
              : {
                  cache_read: 0,
                  cache_write: 0,
                  ...existing?.cost,
                  ...model.cost,
                },
          options: {
            ...existing?.options,
            ...model.options,
          },
          limit: iife(() => {
            const limit = model.limit ?? existing?.limit;
            if (!limit) return { context: 0, output: 0 };
            // `context: null` is the config spelling of "no context limit";
            // the arithmetic downstream keeps reading 0 as "no window to
            // check", and the capability itself travels in `unlimited` (#307).
            return {
              context: limit.context ?? 0,
              output: limit.output ?? existing?.limit?.output ?? 0,
            };
          }),
          unlimited:
            model.unlimited ??
            (model.limit && model.limit.context === null ? true : undefined) ??
            existing?.unlimited,
          modalities: model.modalities ??
            existing?.modalities ?? {
              input: ['text'],
              output: ['text'],
            },
          headers: model.headers,
          provider: model.provider ?? existing?.provider,
        };
        if (model.id && model.id !== modelID) {
          realIdByKey.set(`${providerID}/${modelID}`, model.id);
        }
        parsed.models[modelID] = parsedModel;
      }
      database[providerID] = parsed;
    }

    const disabled = await Config.get().then(
      (cfg) => new Set(cfg.disabled_providers ?? [])
    );
    // load env
    for (const [providerID, provider] of Object.entries(database)) {
      if (disabled.has(providerID)) continue;
      // Find the first truthy env var (supports multiple env var options like Google's
      // GOOGLE_GENERATIVE_AI_API_KEY and GEMINI_API_KEY). Variables that only
      // fill a templated URL or name an account/region are not keys (#334).
      const apiKey = EnvTemplate.credentialEnv(provider)
        .map((item) => process.env[item])
        .find(Boolean);
      if (!apiKey) continue;
      // Always pass the API key - the provider SDK needs it for authentication
      mergeProvider(providerID, { apiKey }, 'env');
    }

    // load apikeys
    for (const [providerID, provider] of Object.entries(await Auth.all())) {
      if (disabled.has(providerID)) continue;
      if (provider.type === 'api') {
        mergeProvider(providerID, { apiKey: provider.key }, 'api');
        continue;
      }
      // Subscription logins without a dedicated custom loader (xAI,
      // DigitalOcean, GitLab) resolve to a key or fetch through their plugin (#334).
      if (provider.type !== 'oauth' || CUSTOM_LOADERS[providerID]) continue;
      if (!database[providerID]) continue;
      const loaderFn = await AuthPlugins.getLoader(providerID);
      if (!loaderFn) continue;
      const result = await loaderFn(
        () => Auth.get(providerID),
        database[providerID]
      ).catch((error) => {
        log.warn(() => ({
          message: 'oauth credentials could not be loaded',
          providerID,
          error: String(error),
        }));
        return undefined;
      });
      if (!result?.apiKey && !result?.fetch) continue;
      const options: Record<string, any> = { ...result.options };
      if (result.apiKey) options['apiKey'] = result.apiKey;
      if (result.baseURL) options['baseURL'] = result.baseURL;
      if (result.fetch) options['fetch'] = result.fetch;
      mergeProvider(providerID, options, 'api');
    }

    // load custom
    for (const [providerID, fn] of Object.entries(CUSTOM_LOADERS)) {
      if (disabled.has(providerID)) continue;
      if (!database[providerID]) continue;
      const result = await fn(database[providerID]);
      if (result && (result.autoload || providers[providerID])) {
        mergeProvider(
          providerID,
          result.options ?? {},
          'custom',
          result.getModel,
          result.sdkOptions
        );
      }
    }

    // load config
    for (const [providerID, provider] of configProviders) {
      // Session ID sharing is Agent request metadata, separate from SDK options.
      const { sendSessionId, ...options } = provider.options ?? {};
      mergeProvider(providerID, options, 'config');
      if (sendSessionId && providers[providerID]) {
        providers[providerID].sendSessionId = true;
      }
    }

    for (const [providerID, provider] of Object.entries(providers)) {
      const filteredModels = Object.fromEntries(
        Object.entries(provider.info.models)
          // Filter out blacklisted models
          .filter(
            ([modelID]) =>
              modelID !== 'gpt-5-chat-latest' &&
              !(providerID === 'openrouter' && modelID === 'openai/gpt-5-chat')
          )
          // Filter out experimental models
          .filter(
            ([, model]) =>
              ((!model.experimental && model.status !== 'alpha') ||
                config.enableExperimentalModels) &&
              model.status !== 'deprecated'
          )
      );
      provider.info.models = filteredModels;

      if (Object.keys(provider.info.models).length === 0) {
        delete providers[providerID];
        continue;
      }
    }
    registryLog.info(() => ({
      message: 'providers available',
      available: Object.keys(providers),
    }));

    /**
     * Enable a keyless provider (gpt4free, Pollinations, local servers) on
     * first explicit use. They stay out of `providers` until then, so they
     * never take part in default or short-name resolution (#334).
     */
    async function activate(providerID: string): Promise<boolean> {
      if (providers[providerID]) return true;
      if (disabled.has(providerID)) return false;
      if (!database[providerID] || !ExtraProviders.isKeyless(providerID)) {
        return false;
      }
      const loader = CUSTOM_LOADERS[providerID];
      const result = loader ? await loader(database[providerID]) : undefined;
      mergeProvider(
        providerID,
        result?.options ?? {},
        'custom',
        result?.getModel,
        result?.sdkOptions
      );
      registryLog.info(() => ({
        message: 'keyless provider enabled on explicit request',
        provider: providerID,
      }));
      return Boolean(providers[providerID]);
    }

    return {
      models,
      providers,
      sdk,
      realIdByKey,
      database,
      activate,
    };
  });

  export async function list() {
    return state().then((state) => state.providers);
  }

  export async function getProvider(providerID: string) {
    const s = await state();
    const id = ExtraProviders.canonicalID(providerID);
    if (!s.providers[id]) await s.activate(id);
    return s.providers[id];
  }

  /**
   * Whether a provider's catalog lists a model. Looks at that one provider
   * only and logs nothing (#313). Routers and local servers that accept any
   * model ID count as listing every model (#334).
   */
  export async function hasModel(providerID: string, modelID: string) {
    const s = await state();
    const provider = s.providers[ExtraProviders.canonicalID(providerID)];
    if (!provider) return false;
    if (provider.info.models[modelID]) return true;
    // Deprecated Kilo aliases still resolve to their replacement (#335).
    const replacement =
      provider.info.id === 'kilo'
        ? Kilo.deprecatedAliasTarget(modelID)
        : undefined;
    if (replacement && provider.info.models[replacement]) return true;
    return ExtraProviders.allowsUnknownModels(provider.info.id);
  }

  /**
   * List the models an active provider serves right now, using its
   * token-free listing endpoint (`/models`). `force` bypasses the cache.
   */
  export async function discoverModels(
    providerID: string,
    input: { force?: boolean } = {}
  ): Promise<ModelDiscovery.DiscoveryResult> {
    const provider = await getProvider(providerID);
    if (!provider) {
      return { status: 'skipped', models: [], error: 'provider not active' };
    }
    const options = provider.options ?? {};
    return ModelDiscovery.discover({
      providerID: provider.info.id,
      npm: provider.info.npm,
      baseURL: options['baseURL'] ?? EnvTemplate.resolve(provider.info.api),
      apiKey:
        typeof options['apiKey'] === 'string' ? options['apiKey'] : undefined,
      headers: options['headers'],
      resourceName:
        options['resourceName'] ??
        (provider.info.id === 'azure'
          ? process.env['AZURE_RESOURCE_NAME']
          : undefined),
      // Providers that sign requests themselves (OAuth) list models the same way.
      fetchImpl:
        typeof options['fetch'] === 'function' ? options['fetch'] : undefined,
      force: input.force,
    });
  }

  /**
   * Look a model up in the provider's own model listing. OpenCode Zen keeps
   * its dedicated free-model lookup; every other provider with a token-free
   * listing endpoint goes through `ModelDiscovery` (#334).
   */
  async function getLiveModelInfo(
    providerID: string,
    modelID: string
  ): Promise<ModelsDev.Model | undefined> {
    if (providerID === 'opencode') {
      return OpenCodeZen.getLiveFreeModelInfo(modelID);
    }
    const s = await state();
    const result = await discoverModels(providerID);
    const found = ModelDiscovery.findModel(result.models, modelID);
    if (!found) return undefined;
    return ModelDiscovery.toModelInfo(found, {
      metadata: ModelDiscovery.catalogueMetadata(
        s.database,
        found.model ?? found.id,
        providerID
      ),
    });
  }

  /** Metadata for a model ID a router or local server accepts unlisted. */
  function passthroughModelInfo(modelID: string): ModelsDev.Model {
    return ModelDiscovery.toModelInfo({ id: modelID, free: true });
  }

  export async function refreshLiveModelInfo(
    providerID: string,
    modelID: string
  ) {
    providerID = ExtraProviders.canonicalID(providerID);
    const info = await getLiveModelInfo(providerID, modelID);
    if (!info) return undefined;

    const s = await state();
    const provider = s.providers[providerID];
    if (provider) {
      provider.info.models[modelID] = info;
      log.info(() => ({
        message: 'model found in provider live model endpoint',
        providerID,
        modelID,
      }));
    }
    return info;
  }

  export async function getModel(providerID: string, modelID: string) {
    providerID = ExtraProviders.canonicalID(providerID);
    // Sessions and configs may still name a withdrawn Kilo alias (#335).
    if (providerID === 'kilo') modelID = resolveKiloDeprecatedAlias(modelID);
    const key = `${providerID}/${modelID}`;
    const s = await state();
    if (s.models.has(key)) return s.models.get(key)!;

    log.info(() => ({ message: 'getModel', providerID, modelID }));

    if (!s.providers[providerID]) await s.activate(providerID);
    const provider = s.providers[providerID];
    if (!provider) {
      // Check if this model ID might exist in another provider (e.g., OpenRouter)
      // This helps users who use formats like "z-ai/glm-4.7" instead of "openrouter/z-ai/glm-4.7"
      const fullModelKey = `${providerID}/${modelID}`;
      let suggestion: string | undefined;

      for (const [knownProviderID, knownProvider] of Object.entries(
        s.providers
      )) {
        if (knownProvider.info.models[fullModelKey]) {
          suggestion = `Did you mean: ${knownProviderID}/${fullModelKey}?`;
          break;
        }
      }

      throw new ModelNotFoundError({ providerID, modelID, suggestion });
    }

    // For synthetic providers (like link-assistant/echo and link-assistant/cache), skip SDK loading
    // These providers have a custom getModel function that creates the model directly
    const isSyntheticProvider =
      providerID === 'link-assistant' || providerID === 'link-assistant/cache';

    // Synthetic models still need metadata for context limits and accounting.
    let info =
      provider.info.models[modelID] ??
      (isSyntheticProvider
        ? {
            ...s.providers['link-assistant'].info.models.echo,
            id: modelID,
            name: modelID,
          }
        : undefined);
    if (!isSyntheticProvider && !info) {
      // Model not in provider's known list - try refreshing the cache first (#200)
      // This handles stale bundled data or expired cache (1-hour TTL)
      log.info(() => ({
        message: 'model not in catalog - refreshing models cache',
        providerID,
        modelID,
      }));
      try {
        await ModelsDev.refresh();
        const freshDB = await ModelsDev.get();
        const freshProvider = freshDB[providerID];
        if (
          freshProvider?.models[modelID] &&
          !(
            providerID === 'opencode' &&
            OpenCodeZen.DEPRECATED_FREE_MODEL_IDS.has(modelID)
          )
        ) {
          // Model found after refresh - update provider info and use it
          provider.info.models[modelID] = freshProvider.models[modelID];
          info = freshProvider.models[modelID];
          log.info(() => ({
            message: 'model found after cache refresh',
            providerID,
            modelID,
          }));
        }
      } catch (refreshError) {
        log.warn(() => ({
          message: 'cache refresh failed',
          error:
            refreshError instanceof Error
              ? refreshError.message
              : String(refreshError),
        }));
      }
    }

    if (!isSyntheticProvider && !info) {
      const liveInfo = await getLiveModelInfo(providerID, modelID);
      if (liveInfo) {
        provider.info.models[modelID] = liveInfo;
        info = liveInfo;
        log.info(() => ({
          message: 'model found in provider live model endpoint',
          providerID,
          modelID,
        }));
      }
    }

    if (
      !isSyntheticProvider &&
      !info &&
      ExtraProviders.allowsUnknownModels(providerID)
    ) {
      // Routers (gpt4free, Pollinations) and local servers accept model IDs
      // that are not listed anywhere; pass the ID through as-is (#334).
      info = passthroughModelInfo(modelID);
      provider.info.models[modelID] = info;
      log.info(() => ({
        message: 'passing unlisted model through to router/local server',
        providerID,
        modelID,
      }));
    }

    if (!isSyntheticProvider && !info) {
      // Model not found even after cache refresh.
      // Check if this is the default model — if so, create synthetic info and proceed (#239).
      // The models.dev API can lag behind the provider's actual model availability.
      // For user-specified models, fail with a clear error (#231) to prevent silent substitution.
      const { providerID: defaultProviderID, modelID: defaultModelID } =
        getDefaultModelParts();
      const isDefaultModel =
        providerID === defaultProviderID && modelID === defaultModelID;
      const availableInProvider = Object.keys(provider.info.models).slice(
        0,
        10
      );

      if (isDefaultModel) {
        // Default model not in models.dev catalog — create synthetic info and try anyway (#239)
        log.warn(() => ({
          message:
            'default model not in provider catalog — creating synthetic info to proceed',
          providerID,
          modelID,
          availableModels: availableInProvider,
        }));
        info = {
          id: modelID,
          name: modelID,
        } as typeof info;
      } else {
        log.error(() => ({
          message:
            'model not found in provider catalog after refresh — refusing to proceed',
          providerID,
          modelID,
          availableModels: availableInProvider,
          totalModels: Object.keys(provider.info.models).length,
        }));

        throw new ModelNotFoundError({
          providerID,
          modelID,
          suggestion:
            `Model "${modelID}" not found in provider "${providerID}" (checked ${Object.keys(provider.info.models).length} models). ` +
            `Available models include: ${availableInProvider.join(', ')}. ` +
            `Use --model ${providerID}/<model-id> with a valid model.`,
        });
      }
    }

    try {
      const keyReal = `${providerID}/${modelID}`;
      const realID = s.realIdByKey.get(keyReal) ?? (info ? info.id : modelID);

      let language: LanguageModel;
      if (isSyntheticProvider && provider.getModel) {
        // For synthetic providers, call getModel directly without SDK
        language = await provider.getModel(null, realID, provider.options);
      } else {
        // For regular providers, load the SDK first
        const sdk = await getSDK(provider.info, info!);
        // Models that need a specific API shape (Bedrock Mantle, models.dev
        // `provider.shape`) pick the SDK method themselves (#334).
        language =
          ParityLoaders.selectByShape(sdk, info!, realID) ??
          (provider.getModel
            ? await provider.getModel(sdk, realID, provider.options)
            : sdk.languageModel(realID));
      }
      log.info(() => ({ message: 'found', providerID, modelID }));
      s.models.set(key, {
        providerID,
        modelID,
        info,
        language,
        npm: isSyntheticProvider
          ? provider.info.npm
          : (info.provider?.npm ?? provider.info.npm),
      });
      return {
        modelID,
        providerID,
        info,
        language,
        npm: info.provider?.npm ?? provider.info.npm,
      };
    } catch (e) {
      if (e instanceof NoSuchModelError)
        throw new ModelNotFoundError(
          {
            modelID: modelID,
            providerID,
          },
          { cause: e }
        );
      throw e;
    }
  }

  /**
   * Get a small/cheap model for auxiliary tasks like title generation and summarization.
   * This is NOT the primary model for user requests - it's used for background tasks.
   *
   * Note: Logs from this function may show a different model than what the user specified.
   * This is by design - we use cheaper models for auxiliary tasks to save tokens/costs.
   *
   * @see https://github.com/link-assistant/agent/issues/179
   */
  export async function getSmallModel(providerID: string) {
    const cfg = await Config.get();

    if (cfg.small_model) {
      const parsed = parseModel(cfg.small_model);
      log.info(() => ({
        message: 'using configured small_model for auxiliary task',
        modelID: parsed.modelID,
        providerID: parsed.providerID,
      }));
      return getModel(parsed.providerID, parsed.modelID);
    }

    const provider = await state().then((state) => state.providers[providerID]);
    if (!provider) return;
    let priority = [
      'claude-haiku-4-5',
      'claude-haiku-4.5',
      '3-5-haiku',
      '3.5-haiku',
      'gemini-2.5-flash',
      'gpt-5-nano',
    ];
    // claude-haiku-4.5 is considered a premium model in github copilot, we shouldn't use premium requests for title gen
    if (providerID === 'github-copilot') {
      priority = priority.filter((m) => m !== 'claude-haiku-4.5');
    }
    if (providerID === 'opencode' || providerID === 'local') {
      priority = Object.keys(OpenCodeZen.FREE_MODEL_OVERRIDES);
    }
    if (providerID === 'kilo') {
      priority = Object.keys(Kilo.FREE_MODELS);
    }
    for (const item of priority) {
      for (const model of Object.keys(provider.info.models)) {
        if (model.includes(item)) {
          log.info(() => ({
            message: 'selected small model for auxiliary task',
            modelID: model,
            providerID,
            hint: 'This model is used for title/summary generation, not primary requests',
          }));
          return getModel(providerID, model);
        }
      }
    }
  }

  const priority = [
    'big-pickle',
    'gpt-5-nano',
    'nemotron-3.5-lightning-free',
    'nemotron-3.5-super-vl-free',
    'gpt-5',
    'claude-sonnet-4',
    'gemini-3-pro',
  ];
  export function sort(models: ModelsDev.Model[]) {
    return sortBy(
      models,
      [
        (model) => priority.findIndex((filter) => model.id.includes(filter)),
        'desc',
      ],
      [(model) => (model.id.includes('latest') ? 0 : 1), 'asc'],
      [(model) => model.id, 'desc']
    );
  }

  export async function defaultModel() {
    const cfg = await Config.get();

    // In dry-run mode, use the echo provider by default
    // This allows testing round-trips and multi-turn conversations without API costs
    // @see https://github.com/link-assistant/agent/issues/89
    if (config.dryRun) {
      log.info('dry-run mode enabled, using echo provider as default');
      return {
        providerID: 'link-assistant',
        modelID: 'echo',
      };
    }

    if (cfg.model) return parseModel(cfg.model);

    const configuredDefaultModel = getDefaultModel();
    if (configuredDefaultModel) {
      log.info(() => ({
        message: 'using configured default model',
        model: configuredDefaultModel,
      }));
      return parseModel(configuredDefaultModel);
    }

    // Prefer opencode provider if available
    const providers = await list().then((val) => Object.values(val));
    const opencodeProvider = providers.find((p) => p.info.id === 'opencode');
    if (opencodeProvider) {
      const [model] = sort(Object.values(opencodeProvider.info.models));
      if (model) {
        log.info(() => ({
          message: 'using opencode provider as default',
          provider: opencodeProvider.info.id,
          model: model.id,
        }));
        return {
          providerID: opencodeProvider.info.id,
          modelID: model.id,
        };
      }
    }

    // Fall back to any available provider if opencode is not available
    const provider = providers.find(
      (p) => !cfg.provider || Object.keys(cfg.provider).includes(p.info.id)
    );
    if (!provider) throw new Error('no providers found');
    const [model] = sort(Object.values(provider.info.models));
    if (!model) throw new Error('no models found');
    return {
      providerID: provider.info.id,
      modelID: model.id,
    };
  }

  export function parseModel(model: string) {
    const [rawProviderID, ...rest] = model.split('/');
    const providerID = ExtraProviders.canonicalID(rawProviderID);
    const modelID = rest.join('/');
    return {
      providerID,
      // Withdrawn Kilo aliases keep working with a warning (#335).
      modelID:
        providerID === 'kilo' ? resolveKiloDeprecatedAlias(modelID) : modelID,
    };
  }

  /**
   * Resolve a short model name (without provider prefix) to the appropriate provider.
   * This function finds which provider should handle a model when no explicit provider is specified.
   *
   * Built-in Kilo free aliases prefer Kilo, including aliases also served by
   * Zen, whose free tier is restricted to OpenCode clients. Other short names
   * resolve against available provider catalogs.
   *
   * @param modelID - Short model name without provider prefix
   * @returns Provider ID that should handle this model, or undefined if not found
   */
  export async function resolveShortModelName(
    modelID: string
  ): Promise<{ providerID: string; modelID: string } | undefined> {
    const s = await state();

    // A withdrawn built-in alias resolves to its Kilo replacement (#335).
    if (Kilo.deprecatedAliasTarget(modelID)) {
      const replacement = resolveKiloDeprecatedAlias(modelID);
      if (s.providers.kilo?.info.models[replacement]) {
        return { providerID: 'kilo', modelID: replacement };
      }
    }

    if (Object.hasOwn(Kilo.FREE_MODELS, modelID)) {
      const kiloProvider = s.providers.kilo;
      if (kiloProvider?.info.models[modelID]) {
        return { providerID: 'kilo', modelID };
      }
    }

    if (modelID === 'formal-ai') {
      const formalAiProvider = s.providers['formal-ai'];
      if (formalAiProvider && formalAiProvider.info.models[modelID]) {
        registryLog.info(() => ({
          message: 'resolved short model name to formal-ai (canonical)',
          name: modelID,
          candidate: `formal-ai/${modelID}`,
        }));
        return { providerID: 'formal-ai', modelID };
      }
    }

    // Check if model exists in any provider
    const matchingProviders: string[] = [];
    for (const [providerID, provider] of Object.entries(s.providers)) {
      if (provider.info.models[modelID]) {
        matchingProviders.push(providerID);
      }
    }

    if (matchingProviders.length === 0) {
      return undefined;
    }

    if (matchingProviders.length === 1) {
      const providerID = matchingProviders[0];
      registryLog.info(() => ({
        message: 'resolved short model name (single match)',
        name: modelID,
        candidate: `${providerID}/${modelID}`,
      }));
      return { providerID, modelID };
    }

    // Multiple providers have this model - prefer OpenCode for shared free models
    // This follows the convention that opencode is the primary free provider
    if (matchingProviders.includes('opencode')) {
      registryLog.info(() => ({
        message: 'resolved short model name to opencode (multiple providers)',
        name: modelID,
        candidate: `opencode/${modelID}`,
        availableProviders: matchingProviders,
      }));
      return { providerID: 'opencode', modelID };
    }

    // Fallback to first matching provider
    const providerID = matchingProviders[0];
    registryLog.info(() => ({
      message: 'resolved short model name (fallback)',
      name: modelID,
      candidate: `${providerID}/${modelID}`,
      availableProviders: matchingProviders,
    }));
    return { providerID, modelID };
  }

  /**
   * Parse a model string that may or may not include a provider prefix.
   * If no provider is specified, attempts to resolve the short model name to the appropriate provider.
   *
   * IMPORTANT: If the model cannot be resolved, this function throws an error instead of
   * silently falling back to a default. This ensures the user gets their requested model
   * or a clear error explaining why it's not available.
   *
   * Examples:
   * - "kilo/nemotron-3.5-super-vl-free" -> { providerID: "kilo", modelID: "nemotron-3.5-super-vl-free" }
   * - "nemotron-3.5-super-vl-free" -> { providerID: "kilo", modelID: "nemotron-3.5-super-vl-free" } (resolved)
   * - "nemotron-3-super-free" -> { providerID: "kilo", modelID: "nemotron-3.5-super-vl-free" } (deprecated alias, warns)
   * - "big-pickle" -> { providerID: "opencode", modelID: "big-pickle" } (resolved)
   * - "nonexistent-model" -> throws ModelNotFoundError
   *
   * @param model - Model string with or without provider prefix
   * @returns Parsed provider ID and model ID
   * @throws ModelNotFoundError if the model cannot be found in any provider
   * @see https://github.com/link-assistant/agent/issues/194
   */
  export async function parseModelWithResolution(
    model: string
  ): Promise<{ providerID: string; modelID: string }> {
    // Check if model includes a provider prefix
    if (model.includes('/')) {
      // Explicit provider specified - use it directly
      return parseModel(model);
    }

    // No provider prefix - try to resolve the short model name
    const resolved = await resolveShortModelName(model);
    if (resolved) {
      return resolved;
    }

    // Unable to resolve - fail with a clear error instead of silently falling back
    // This prevents the issue where user requests model X but gets model Y
    // See: https://github.com/link-assistant/agent/issues/194
    const s = await state();
    const availableModels: string[] = [];

    // Collect some available models to suggest
    for (const [providerID, provider] of Object.entries(s.providers)) {
      for (const modelID of Object.keys(provider.info.models).slice(0, 3)) {
        availableModels.push(`${providerID}/${modelID}`);
      }
      if (availableModels.length >= 6) break;
    }

    const suggestion =
      availableModels.length > 0
        ? `Model "${model}" not found in any provider. Available models include: ${availableModels.join(', ')}. Use --model provider/model-id format for explicit selection.`
        : `Model "${model}" not found. No providers are currently available. Check your API keys or authentication.`;

    log.error(() => ({
      message: 'model not found - refusing to silently fallback',
      requestedModel: model,
      availableModels,
    }));

    throw new ModelNotFoundError({
      providerID: 'unknown',
      modelID: model,
      suggestion,
    });
  }

  /**
   * Defines models that are available in multiple free providers.
   * When one provider hits rate limits, the system can try an alternative.
   *
   * Note: This is only used for models without explicit provider specification.
   * If user specifies "kilo/nemotron-3.5-super-vl-free", no fallback will occur.
   */
  const SHARED_FREE_MODELS: Record<string, string[]> = {
    'nemotron-3.5-lightning-free': ['kilo', 'opencode'],
  };

  /**
   * Get alternative providers for a model when the primary provider fails (e.g., rate limited).
   * This function returns a list of alternative providers that offer the same model.
   *
   * Note: This only returns alternatives for models without explicit provider specification.
   * If the original request had an explicit provider (like "kilo/nemotron-3.5-super-vl-free"), this returns empty array.
   *
   * @param modelID - The model ID to find alternatives for
   * @param failedProviderID - The provider that failed
   * @param wasExplicitProvider - Whether the user explicitly specified the provider
   * @returns Array of alternative provider IDs that can serve this model
   */
  export async function getAlternativeProviders(
    modelID: string,
    failedProviderID: string,
    wasExplicitProvider: boolean
  ): Promise<string[]> {
    // If the user explicitly specified a provider, don't offer alternatives
    if (wasExplicitProvider) {
      log.info(() => ({
        message: 'no alternative providers (explicit provider specified)',
        modelID,
        failedProviderID,
      }));
      return [];
    }

    // Check if this is a shared model
    const sharedProviders = SHARED_FREE_MODELS[modelID];
    if (!sharedProviders) {
      // Not a shared model, no alternatives
      return [];
    }

    // Get alternative providers (excluding the failed one)
    const s = await state();
    const alternatives = sharedProviders.filter(
      (p) => p !== failedProviderID && s.providers[p]
    );

    if (alternatives.length > 0) {
      log.info(() => ({
        message: 'found alternative providers for rate-limited model',
        modelID,
        failedProviderID,
        alternatives,
      }));
    }

    return alternatives;
  }

  /**
   * Checks if an error indicates a rate limit issue.
   * @param error - The error to check
   * @returns true if the error indicates a rate limit
   */
  export function isRateLimitError(error: unknown): boolean {
    if (!(error instanceof Error)) return false;

    const message = error.message.toLowerCase();
    const name = error.name.toLowerCase();

    return (
      message.includes('rate limit') ||
      message.includes('ratelimit') ||
      message.includes('too many requests') ||
      message.includes('429') ||
      name.includes('ratelimit')
    );
  }

  export const ModelNotFoundError = NamedError.create(
    'ProviderModelNotFoundError',
    z.object({
      providerID: z.string(),
      modelID: z.string(),
      suggestion: z.string().optional(),
    })
  );

  export const InitError = NamedError.create(
    'ProviderInitError',
    z.object({
      providerID: z.string(),
    })
  );
}
