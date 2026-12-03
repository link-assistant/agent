import { getModelCapabilities } from '@ai-sdk/anthropic/internal';
import type { CallWarning, LanguageModelUsage } from 'ai';
import z from 'zod';
import { Bus } from '../bus';
import type { Provider } from '../provider/provider';
import { ProviderTransform } from '../provider/transform';
import { Log } from '../util/log';
import type { CompletionOverrides } from './completion-overrides';

type Model = Awaited<ReturnType<typeof Provider.getModel>>;
type Option = 'reasoning-effort' | 'max-output-tokens';
const log = Log.create({ service: 'session.prompt' });

export const CompletionWarning = Bus.event(
  'session.completion-warning',
  z.object({
    sessionID: z.string(),
    providerID: z.string(),
    modelID: z.string(),
    code: z.enum(['completion_option_ignored', 'completion_option_adjusted']),
    option: z.enum(['reasoning-effort', 'max-output-tokens']),
    requested: z.union([z.string(), z.number()]),
    message: z.string(),
  })
);

const thinkingBudgets = { low: 1024, medium: 4096, high: 8192 };

// These SDKs implement the AI SDK's shared reasoning setting. The SDK
// translates it into the options accepted by the selected model.
const sdkReasoning = new Set([
  '@ai-sdk/alibaba',
  '@ai-sdk/amazon-bedrock',
  '@ai-sdk/cerebras',
  '@ai-sdk/cohere',
  '@ai-sdk/deepinfra',
  '@ai-sdk/deepseek',
  '@ai-sdk/fireworks',
  '@ai-sdk/gateway',
  '@ai-sdk/google',
  '@ai-sdk/google-vertex',
  '@ai-sdk/groq',
  '@ai-sdk/mistral',
  '@ai-sdk/perplexity',
  '@ai-sdk/togetherai',
  '@ai-sdk/xai',
]);

/**
 * Cap maxOutputTokens so that estimated input + output never exceeds
 * the model's context limit. This prevents "context length exceeded" errors
 * when the conversation has grown close to the model's limit.
 *
 * Reserves up to 1024 tokens when the input estimate leaves little space.
 * Returns baseMaxOutput unchanged if contextLimit is 0 (unknown).
 * @see https://github.com/link-assistant/agent/issues/249
 */
export function capOutputTokensToContext(input: {
  baseMaxOutput: number;
  contextLimit: number;
  estimatedInputTokens: number;
}): number {
  if (input.contextLimit <= 0) return input.baseMaxOutput;
  const available = input.contextLimit - input.estimatedInputTokens;
  if (available < 1024) {
    log.warn(() => ({
      message:
        'estimated input tokens near or exceeding context limit — capping output to 1024',
      contextLimit: input.contextLimit,
      estimatedInputTokens: input.estimatedInputTokens,
      available,
    }));
    return Math.min(1024, input.baseMaxOutput);
  }
  const capped = Math.min(input.baseMaxOutput, available);
  if (capped < input.baseMaxOutput) {
    log.info(() => ({
      message: 'capped maxOutputTokens to fit within context limit',
      baseMaxOutput: input.baseMaxOutput,
      cappedMaxOutput: capped,
      contextLimit: input.contextLimit,
      estimatedInputTokens: input.estimatedInputTokens,
    }));
  }
  return capped;
}

export function completionSettings(input: {
  model: Model;
  sessionID: string;
  overrides?: CompletionOverrides;
  options?: Record<string, any>;
  maxOutputTokens?: number;
}) {
  const { model, sessionID, overrides, options = {} } = input;
  const { npm, providerID, modelID } = model;
  const baseProviderOptions = ProviderTransform.providerOptions(
    npm,
    providerID,
    options
  );
  const effort = overrides?.reasoningEffort;
  const requestedMax = overrides?.maxOutputTokens;
  if (effort === undefined && requestedMax === undefined) {
    return {
      maxOutputTokens: input.maxOutputTokens,
      providerOptions: baseProviderOptions,
    };
  }

  const modelLimit = model.info?.limit?.output || Infinity;
  const outputLimit =
    requestedMax === undefined
      ? input.maxOutputTokens
      : Math.min(requestedMax, input.maxOutputTokens ?? Infinity, modelLimit);
  let maxOutputTokens = outputLimit;
  const adjustedOptions = { ...options };
  let reasoning: typeof effort;
  const reported = new Set<string>();
  const warn = (option: Option, message: string, adjusted = false) => {
    const requested = option === 'reasoning-effort' ? effort : requestedMax;
    if (requested === undefined || reported.has(message)) return;
    reported.add(message);
    void Bus.publish(CompletionWarning, {
      sessionID,
      providerID,
      modelID,
      option,
      requested,
      code: adjusted
        ? 'completion_option_adjusted'
        : 'completion_option_ignored',
      message: `${providerID}/${modelID}: ${message}`,
    });
  };

  const mantle = npm === '@ai-sdk/amazon-bedrock/mantle';
  const openai = npm === '@ai-sdk/openai' || npm === '@ai-sdk/azure' || mantle;
  const compatible = npm === '@ai-sdk/openai-compatible';
  const openrouter = npm === '@openrouter/ai-sdk-provider';
  const apiModelID =
    (typeof model.language === 'object' && model.language.modelId) || modelID;
  const bedrock = npm === '@ai-sdk/amazon-bedrock';
  const anthropic =
    npm === '@ai-sdk/anthropic' ||
    npm === '@ai-sdk/google-vertex/anthropic' ||
    (bedrock && apiModelID.includes('claude-'));
  const thinkingOption = bedrock ? 'reasoningConfig' : 'thinking';
  const effortOption = bedrock ? 'maxReasoningEffort' : 'effort';
  const google = npm === '@ai-sdk/google' || npm === '@ai-sdk/google-vertex';
  const synthetic =
    providerID === 'link-assistant' || providerID === 'link-assistant/cache';

  if (effort !== undefined) {
    if (!model.info?.reasoning || synthetic) {
      warn(
        'reasoning-effort',
        'The selected model does not support reasoning effort.'
      );
    } else if (openai || compatible) {
      adjustedOptions['reasoningEffort'] = effort;
      if (openai) delete adjustedOptions['reasoningEffortUpdate'];
    } else if (openrouter) {
      const { max_tokens: _budget, ...previous } =
        adjustedOptions['reasoning'] ?? {};
      adjustedOptions['reasoning'] = { ...previous, enabled: true, effort };
    } else if (anthropic) {
      // Older Claude models use an explicit token budget. Newer models expose
      // effort with adaptive thinking.
      const { supportsAdaptiveThinking, isKnownModel } =
        getModelCapabilities(apiModelID);
      if (isKnownModel && !supportsAdaptiveThinking) {
        delete adjustedOptions[effortOption];
        adjustedOptions[thinkingOption] = {
          type: 'enabled',
          budgetTokens: thinkingBudgets[effort],
        };
      } else {
        const thinking = {
          type: 'adaptive',
          display: options[thinkingOption]?.display,
        };
        adjustedOptions[thinkingOption] = bedrock
          ? { ...thinking, [effortOption]: effort }
          : thinking;
        if (!bedrock) adjustedOptions[effortOption] = effort;
      }
    } else if (sdkReasoning.has(npm ?? '')) {
      reasoning = effort;
      delete adjustedOptions['reasoningEffort'];
      delete adjustedOptions['reasoning'];
      if (bedrock) delete adjustedOptions['reasoningConfig'];
      if (npm === '@ai-sdk/alibaba') {
        delete adjustedOptions['enableThinking'];
        delete adjustedOptions['thinkingBudget'];
      }
      if (npm === '@ai-sdk/cohere' || npm === '@ai-sdk/deepseek') {
        delete adjustedOptions['thinking'];
      }
      if (google) {
        const {
          thinkingBudget: _budget,
          thinkingLevel: _level,
          ...thinking
        } = adjustedOptions['thinkingConfig'] ?? {};
        adjustedOptions['thinkingConfig'] = thinking;
        // https://ai.google.dev/gemini-api/docs/thinking
        if (effort === 'medium' && apiModelID === 'gemini-3-pro-preview') {
          reasoning = 'high';
          warn(
            'reasoning-effort',
            'Gemini 3 Pro supports low and high; applied high.',
            true
          );
        }
      }
    } else {
      warn(
        'reasoning-effort',
        'The provider adapter does not support reasoning effort.'
      );
    }
  }

  if (requestedMax !== undefined) {
    if (synthetic) {
      warn(
        'max-output-tokens',
        'The local model does not enforce a token limit.'
      );
    }
    // Raw provider options can take precedence over the shared SDK limit.
    delete adjustedOptions['maxCompletionTokens'];
    delete adjustedOptions['max_completion_tokens'];
    delete adjustedOptions['max_output_tokens'];
    delete adjustedOptions['max_tokens'];
  }

  if (anthropic && adjustedOptions[thinkingOption]?.type === 'enabled') {
    const total =
      requestedMax !== undefined
        ? outputLimit
        : Math.min(
            modelLimit,
            (input.maxOutputTokens ?? modelLimit) +
              (npm === '@ai-sdk/anthropic' &&
              options['thinking']?.type === 'enabled'
                ? (options['thinking'].budgetTokens ?? 1024)
                : 0)
          );
    if (total !== undefined && Number.isFinite(total)) {
      // These SDKs add the thinking budget to maxOutputTokens for Claude.
      const budget = adjustedOptions[thinkingOption].budgetTokens ?? 1024;
      if (total <= 1024) {
        adjustedOptions[thinkingOption] = { type: 'disabled' };
        maxOutputTokens = total;
        warn(
          'reasoning-effort',
          'This model needs at least 1024 thinking tokens plus output tokens.'
        );
      } else {
        const appliedBudget = Math.min(
          budget,
          Math.max(1024, Math.floor(total / 2))
        );
        adjustedOptions[thinkingOption] = {
          ...adjustedOptions[thinkingOption],
          budgetTokens: appliedBudget,
        };
        maxOutputTokens = total - appliedBudget;
        if (appliedBudget < budget) {
          warn(
            'reasoning-effort',
            `The output limit reduced the thinking budget to ${appliedBudget} tokens.`,
            true
          );
        }
      }
    }
  }

  const optionKey = openrouter
    ? 'openrouter'
    : google
      ? npm === '@ai-sdk/google'
        ? 'google'
        : 'googleVertex'
      : mantle
        ? 'openai'
        : anthropic && !bedrock
          ? 'anthropic'
          : undefined;
  return {
    maxOutputTokens,
    reasoning,
    providerOptions: optionKey
      ? { [optionKey]: adjustedOptions }
      : ProviderTransform.providerOptions(npm, providerID, adjustedOptions),
    onStepEnd({
      warnings,
      usage,
    }: {
      warnings?: CallWarning[];
      usage: LanguageModelUsage;
    }) {
      for (const warning of warnings ?? []) {
        if (warning.type !== 'unsupported' && warning.type !== 'compatibility')
          continue;
        const feature = warning.feature.toLowerCase();
        const message =
          warning.details ??
          `The provider reported unsupported ${warning.feature}.`;
        if (/(reasoning|thinking|\.effort)/.test(feature)) {
          warn('reasoning-effort', message, warning.type === 'compatibility');
        } else if (/max.*tokens/i.test(feature)) {
          warn('max-output-tokens', message, warning.type === 'compatibility');
        }
      }
      if (
        !synthetic &&
        outputLimit !== undefined &&
        (usage.outputTokens ?? 0) > outputLimit
      ) {
        warn(
          'max-output-tokens',
          `The provider reported ${usage.outputTokens} output tokens, above the ${outputLimit}-token request limit.`
        );
      }
    },
  };
}
