import { streamText, wrapLanguageModel } from 'ai';
import { Session } from '.';
import { Identifier } from '../id/id';
import { Instance } from '../project/instance';
import { Provider } from '../provider/provider';
import { MessageV2 } from './message-v2';
import { SystemPrompt } from './system';
import { Bus } from '../bus';
import z from 'zod';
import { ModelsDev } from '../provider/models';
import { SessionPrompt } from './prompt';
import type { CompletionOverrides } from './completion-overrides';
import { completionSettings } from './completion';
import { config, isVerbose } from '../config/config';
import { Token } from '../util/token';
import { Log } from '../util/log';
import { ProviderTransform } from '../provider/transform';
import { SessionProcessor } from './processor';
import { fn } from '../util/fn';
import { NamedError } from '../util/error';
import { summaryText, updateOverview } from './checkpoints';

export namespace SessionCompaction {
  const log = Log.create({ service: 'session.compaction' });

  export const Event = {
    Compacted: Bus.event(
      'session.compacted',
      z.object({
        sessionID: z.string(),
      })
    ),
  };

  /**
   * Default safety margin ratio for compaction trigger.
   * We trigger compaction at 75% of usable context to avoid hitting hard limits.
   * This means we stop 25% before (context - output) tokens.
   *
   * Lowered from 0.85 to 0.75 (matching OpenCode upstream) because:
   * - When providers return 0 token counts, the system relies on estimated tokens
   *   which can be inaccurate, so a larger safety buffer is needed.
   * - Gemini CLI uses 50%, OpenCode upstream uses 75%, Claude Code uses ~83.5%.
   * - A 75% threshold provides a good balance between context utilization and
   *   preventing context overflow errors.
   * @see https://github.com/link-assistant/agent/issues/217
   * @see https://github.com/link-assistant/agent/issues/249
   */
  export const OVERFLOW_SAFETY_MARGIN = 0.75;

  /**
   * A single compaction model entry in the cascade.
   * @see https://github.com/link-assistant/agent/issues/232
   */
  export interface CompactionModelEntry {
    providerID: string;
    modelID: string;
    useSameModel: boolean;
  }

  /**
   * Compaction model configuration passed from CLI.
   * Supports both single model (backward compat) and cascade of models (#232).
   * @see https://github.com/link-assistant/agent/issues/219
   * @see https://github.com/link-assistant/agent/issues/232
   */
  export interface CompactionModelConfig {
    providerID: string;
    modelID: string;
    useSameModel: boolean;
    compactionSafetyMarginPercent: number;
    /**
     * Ordered cascade of compaction models from smallest/cheapest to largest.
     * When present, the system tries each model in order during compaction.
     * If used context exceeds a model's limit or its rate limit is reached,
     * the next model is tried.
     * @see https://github.com/link-assistant/agent/issues/232
     */
    compactionModels?: CompactionModelEntry[];
  }

  /**
   * Compute the effective safety margin ratio.
   *
   * When the compaction model has a larger context window than the base model,
   * the entire base model context can be used (ratio = 1.0, i.e. 0% margin),
   * because the compaction model can ingest all of it.
   *
   * When the compaction model has equal or smaller context, the configured
   * safety margin applies (default 15% → ratio 0.85).
   *
   * @see https://github.com/link-assistant/agent/issues/219
   */
  export function computeSafetyMarginRatio(input: {
    baseModelContextLimit: number;
    compactionModel?: CompactionModelConfig;
    compactionModelContextLimit?: number;
  }): number {
    const compactionModelConfig = input.compactionModel;
    if (!compactionModelConfig) return OVERFLOW_SAFETY_MARGIN;

    const compactionSafetyMarginPercent =
      compactionModelConfig.compactionSafetyMarginPercent;
    const configuredRatio = 1 - compactionSafetyMarginPercent / 100;

    // When using the same model, always apply the configured safety margin
    if (compactionModelConfig.useSameModel) return configuredRatio;

    // When compaction model has a larger context, no safety margin needed
    const compactionContextLimit = input.compactionModelContextLimit ?? 0;
    if (
      compactionContextLimit > 0 &&
      compactionContextLimit > input.baseModelContextLimit
    ) {
      log.info(() => ({
        message:
          'compaction model has larger context — using full base model context',
        baseModelContextLimit: input.baseModelContextLimit,
        compactionModelContextLimit: compactionContextLimit,
      }));
      return 1.0;
    }

    return configuredRatio;
  }

  export function isOverflow(input: {
    tokens: MessageV2.Assistant['tokens'];
    model: ModelsDev.Model;
    compactionModel?: CompactionModelConfig;
    compactionModelContextLimit?: number;
    /**
     * Optional estimated input tokens from message content.
     * Used as fallback when provider returns 0 for all token counts.
     * This prevents the system from never triggering compaction when
     * providers don't report token usage.
     * @see https://github.com/link-assistant/agent/issues/249
     */
    estimatedInputTokens?: number;
  }) {
    if (config.disableAutocompact) return false;
    // A model without a context window can never overflow it (#307).
    if (ModelsDev.hasUnlimitedContext(input.model)) return false;
    const baseModelContextLimit = input.model.limit.context;
    if (baseModelContextLimit === 0) return false;
    const providerCount =
      input.tokens.input + input.tokens.cache.read + input.tokens.output;
    // When provider returns 0 for all token counts, use the estimated input tokens
    // as a fallback. This prevents the system from never triggering compaction
    // when providers (e.g., OpenCode with Nvidia/nemotron) don't report token usage.
    // @see https://github.com/link-assistant/agent/issues/249
    const count =
      providerCount > 0 ? providerCount : (input.estimatedInputTokens ?? 0);
    const outputTokenLimit =
      Math.min(input.model.limit.output, SessionPrompt.OUTPUT_TOKEN_MAX) ||
      SessionPrompt.OUTPUT_TOKEN_MAX;
    const usableContextWindow = baseModelContextLimit - outputTokenLimit;
    const safetyMarginRatio = computeSafetyMarginRatio({
      baseModelContextLimit,
      compactionModel: input.compactionModel,
      compactionModelContextLimit: input.compactionModelContextLimit,
    });
    const safeLimit = Math.floor(usableContextWindow * safetyMarginRatio);
    const overflow = count > safeLimit;
    log.info(() => ({
      message: 'overflow check',
      modelID: input.model.id,
      contextLimit: baseModelContextLimit,
      outputLimit: outputTokenLimit,
      usableContextWindow,
      safeLimit,
      safetyMarginRatio,
      compactionModelID: input.compactionModel?.modelID,
      compactionModelContextLimit: input.compactionModelContextLimit,
      currentTokens: count,
      providerTokens: providerCount,
      estimatedInputTokens: input.estimatedInputTokens ?? 0,
      usingEstimate:
        providerCount === 0 && (input.estimatedInputTokens ?? 0) > 0,
      tokensBreakdown: {
        input: input.tokens.input,
        cacheRead: input.tokens.cache.read,
        output: input.tokens.output,
      },
      overflow,
      headroom: safeLimit - count,
    }));
    return overflow;
  }

  /**
   * Compute context diagnostics for a given model and token usage.
   * Used in step-finish parts to show context usage in JSON output.
   * @see https://github.com/link-assistant/agent/issues/217
   */
  export function contextDiagnostics(input: {
    tokens: { input: number; output: number; cache: { read: number } };
    model: ModelsDev.Model;
    compactionModel?: CompactionModelConfig;
    compactionModelContextLimit?: number;
  }): MessageV2.ContextDiagnostics | undefined {
    if (ModelsDev.hasUnlimitedContext(input.model)) return undefined;
    const contextLimit = input.model.limit.context;
    if (contextLimit === 0) return undefined;
    const outputLimit =
      Math.min(input.model.limit.output, SessionPrompt.OUTPUT_TOKEN_MAX) ||
      SessionPrompt.OUTPUT_TOKEN_MAX;
    const usableContext = contextLimit - outputLimit;
    const safetyMarginRatio = computeSafetyMarginRatio({
      baseModelContextLimit: contextLimit,
      compactionModel: input.compactionModel,
      compactionModelContextLimit: input.compactionModelContextLimit,
    });
    const safeLimit = Math.floor(usableContext * safetyMarginRatio);
    const currentTokens =
      input.tokens.input + input.tokens.cache.read + input.tokens.output;
    return {
      contextLimit,
      outputLimit,
      usableContext,
      safeLimit,
      safetyMargin: safetyMarginRatio,
      currentTokens,
      headroom: safeLimit - currentTokens,
      overflow: currentTokens > safeLimit,
    };
  }

  export const PRUNE_MINIMUM = 20_000;
  export const PRUNE_PROTECT = 40_000;

  // goes backwards through parts until there are 40_000 tokens worth of tool
  // calls. then erases output of previous tool calls. idea is to throw away old
  // tool calls that are no longer relevant.
  export async function prune(input: { sessionID: string }) {
    if (config.disablePrune) return;
    log.info(() => ({ message: 'pruning' }));
    const msgs = await Session.messages({ sessionID: input.sessionID });
    let total = 0;
    let pruned = 0;
    const toPrune = [];
    let turns = 0;

    loop: for (let msgIndex = msgs.length - 1; msgIndex >= 0; msgIndex--) {
      const msg = msgs[msgIndex];
      if (msg.info.role === 'user') turns++;
      if (turns < 2) continue;
      if (msg.info.role === 'assistant' && msg.info.summary) break loop;
      for (let partIndex = msg.parts.length - 1; partIndex >= 0; partIndex--) {
        const part = msg.parts[partIndex];
        if (part.type === 'tool')
          if (part.state.status === 'completed') {
            if (part.state.time.compacted) break loop;
            const estimate = Token.estimate(part.state.output);
            total += estimate;
            if (total > PRUNE_PROTECT) {
              pruned += estimate;
              toPrune.push(part);
            }
          }
      }
    }
    log.info(() => ({ message: 'found', pruned, total }));
    if (pruned > PRUNE_MINIMUM) {
      for (const part of toPrune) {
        if (part.state.status === 'completed') {
          part.state.time.compacted = Date.now();
          await Session.updatePart(part);
        }
      }
      log.info(() => ({ message: 'pruned', count: toPrune.length }));
    }
  }

  export async function process(input: {
    parentID: string;
    messages: MessageV2.WithParts[];
    sessionID: string;
    model: {
      providerID: string;
      modelID: string;
    };
    abort: AbortSignal;
    completion?: CompletionOverrides;
    previous?: string;
  }) {
    log.info(() => ({
      message: 'compaction process starting',
      providerID: input.model.providerID,
      modelID: input.model.modelID,
      messageCount: input.messages.length,
      sessionID: input.sessionID,
    }));
    const model = await Provider.getModel(
      input.model.providerID,
      input.model.modelID
    );
    if (isVerbose()) {
      log.info(() => ({
        message: 'compaction model loaded',
        providerID: model.providerID,
        modelID: model.modelID,
        npm: model.npm,
        contextLimit: model.info.limit.context,
        outputLimit: model.info.limit.output,
      }));
    }
    const system = [...SystemPrompt.summarize(model.providerID)];
    const msg = (await Session.updateMessage({
      id: Identifier.occurrence(
        'message',
        input.sessionID,
        'assistant',
        input.parentID,
        'compaction'
      ),
      role: 'assistant',
      parentID: input.parentID,
      sessionID: input.sessionID,
      mode: 'build',
      summary: true,
      path: {
        cwd: Instance.directory,
        root: Instance.worktree,
      },
      cost: 0,
      tokens: {
        output: 0,
        input: 0,
        reasoning: 0,
        cache: { read: 0, write: 0 },
      },
      modelID: input.model.modelID,
      providerID: model.providerID,
      time: {
        created: Date.now(),
      },
    })) as MessageV2.Assistant;
    const processor = SessionProcessor.create({
      assistantMessage: msg,
      sessionID: input.sessionID,
      providerID: input.model.providerID,
      model: model.info,
      abort: input.abort,
    });
    // Pre-convert messages to ModelMessage format (async in AI SDK 6.0+)
    const parent = input.messages.find((m) => m.info.id === input.parentID);
    const replay = parent?.parts.some(
      (p) => p.type === 'compaction' && p.replayLastUser
    );
    const modelMessages = await MessageV2.toModelMessage(
      input.messages.filter((m, i) => {
        if (replay && i === input.messages.length - 2) return false;
        if (m.info.role !== 'assistant' || m.info.error === undefined) {
          return true;
        }
        if (
          MessageV2.AbortedError.isInstance(m.info.error) &&
          m.parts.some(
            (part) => part.type !== 'step-start' && part.type !== 'reasoning'
          )
        ) {
          return true;
        }

        return false;
      }),
      { providerID: model.providerID, modelID: model.modelID }
    );
    // Defensive check: ensure modelMessages is iterable (AI SDK 6.0.1 compatibility fix)
    const safeModelMessages = Array.isArray(modelMessages) ? modelMessages : [];

    if (isVerbose()) {
      log.info(() => ({
        message: 'compaction streamText call',
        providerID: model.providerID,
        modelID: model.modelID,
        systemPromptCount: system.length,
        modelMessageCount: safeModelMessages.length,
        filteredMessageCount: input.messages.length - safeModelMessages.length,
        toolCall: model.info.tool_call,
      }));
    }

    const result = await processor.process(() =>
      streamText({
        onError(error) {
          log.error(() => ({ message: 'stream error', error }));
        },
        // set to 0, we handle loop
        maxRetries: 0,
        ...completionSettings({
          model,
          sessionID: input.sessionID,
          overrides: input.completion,
          options: {
            ...ProviderTransform.options(
              model.providerID,
              model.modelID,
              model.npm ?? '',
              input.sessionID
            ),
            ...model.info.options,
          },
        }),
        headers: model.info.headers,
        abortSignal: input.abort,
        tools: model.info.tool_call ? {} : undefined,
        instructions: system.map((content) => ({ role: 'system', content })),
        messages: [
          ...safeModelMessages,
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: "Provide a detailed but concise summary of our conversation above. Focus on information that would be helpful for continuing the conversation, including what we did, what we're doing, which files we're working on, and what we're going to do next.",
              },
            ],
          },
        ],
        model: wrapLanguageModel({
          model: model.language,
          middleware: [
            {
              async transformParams(args) {
                if (args.type === 'stream') {
                  // @ts-expect-error
                  args.params.prompt = ProviderTransform.message(
                    args.params.prompt,
                    model.providerID,
                    model.modelID,
                    model.npm
                  );
                }
                return args.params;
              },
            },
          ],
        }),
      })
    );
    // The summary request itself overflowed: compacting again would send the
    // same history, so stop with a clear error (upstream #14707).
    if (result === 'compact') {
      processor.message.error = new MessageV2.ContextOverflowError({
        message:
          'Conversation history too large to compact - exceeds model context limit',
      }).toObject();
      await Session.updateMessage(processor.message);
      Bus.publish(Session.Event.Error, {
        sessionID: input.sessionID,
        error: processor.message.error,
      });
      return 'stop';
    }
    if (result !== 'continue' || processor.message.error || input.abort.aborted)
      return 'stop';
    if (
      config.saveCompactionCheckpoints ||
      config.experimentalConversationSummary
    ) {
      const summary = summaryText(await MessageV2.parts(msg.id));
      if (!summary || processor.message.finish !== 'stop') {
        processor.message.error = new NamedError.Unknown({
          message: 'Compaction did not produce a complete checkpoint summary',
        }).toObject();
        await Session.updateMessage(processor.message);
        Bus.publish(Session.Event.Error, {
          sessionID: input.sessionID,
          error: processor.message.error,
        });
        return 'stop';
      }
      if (config.saveCompactionCheckpoints) {
        processor.message.checkpoint = true;
        await Session.updateMessage(processor.message);
      }
      if (config.experimentalConversationSummary) {
        processor.message.conversationSummary = await updateOverview({
          model,
          sessionID: input.sessionID,
          completion: input.completion,
          abort: input.abort,
          previous: input.previous,
          checkpoint: summary,
        });
        if (processor.message.conversationSummary)
          await Session.updateMessage(processor.message);
      }
    }
    if (input.abort.aborted) return 'stop';
    // The summarizer can differ from the user's model. Resume with the
    // original provider, system prompt, tools, cascade and output settings.
    if (replay) return 'continue';
    const continueMsg = await Session.updateMessage({
      id: Identifier.occurrence('message', input.sessionID, 'user', 'continue'),
      role: 'user',
      sessionID: input.sessionID,
      time: {
        created: Date.now(),
      },
      ...(parent?.info.role === 'user'
        ? requestSettings(parent.info)
        : { agent: 'build', model: input.model }),
    });
    await Session.updatePart({
      id: Identifier.address('part', continueMsg.id, 'text', 'continue'),
      messageID: continueMsg.id,
      sessionID: input.sessionID,
      type: 'text',
      synthetic: true,
      text: 'Continue if you have next steps',
      time: {
        start: Date.now(),
        end: Date.now(),
      },
    });
    return 'continue';
  }

  function requestSettings(user: MessageV2.User) {
    const { id, sessionID, role, time, summary, ...settings } = user;
    return settings;
  }

  export const create = fn(
    z.object({
      sessionID: Identifier.schema('session'),
      model: MessageV2.User.shape.model,
      user: MessageV2.User.optional(),
      replayLastUser: z.boolean().optional(),
    }),
    async (input) => {
      const msg = await Session.updateMessage({
        id: Identifier.occurrence(
          'message',
          input.sessionID,
          'user',
          'compaction'
        ),
        role: 'user',
        ...(input.user
          ? requestSettings(input.user)
          : { agent: 'build', model: input.model }),
        sessionID: input.sessionID,
        time: {
          created: Date.now(),
        },
      });
      await Session.updatePart({
        id: Identifier.address('part', msg.id, 'compaction'),
        messageID: msg.id,
        sessionID: msg.sessionID,
        type: 'compaction',
        replayLastUser: input.replayLastUser || undefined,
      });
    }
  );
}
