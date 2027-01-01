import { Provider } from '../provider/provider';
import { fn } from '../util/fn';
import z from 'zod';
import { Session } from '.';
import { generateText } from 'ai';
import { MessageV2 } from './message-v2';
import { Identifier } from '../id/id';
import { Snapshot } from '../snapshot';
import { completionSettings } from './completion';
import { SystemPrompt } from './system';
import { Log } from '../util/log';
import path from 'path';
import { Instance } from '../project/instance';
import { Storage } from '../storage/storage';
import { Bus } from '../bus';
import { config, isVerbose } from '../config/config';
import { ModelsDev } from '../provider/models';
import { Token } from '../util/token';

export namespace SessionSummary {
  const log = Log.create({ service: 'session.summary' });

  export const summarize = fn(
    z.object({
      sessionID: z.string(),
      messageID: z.string(),
    }),
    async (input) => {
      // Summarization is a side quest: its whole product is a session title, a
      // body and a diff stat, and it runs concurrently with the turn it
      // describes. Neither caller awaits it, so a rejection escaping this
      // function has no handler anywhere and becomes an `unhandledRejection`,
      // which exits the process with status 1 and aborts the streaming turn.
      // A failed title must never be a failed run.
      // See: https://github.com/link-assistant/agent/issues/304
      try {
        const all = await Session.messages({ sessionID: input.sessionID });
        await Promise.all([
          summarizeSession({ sessionID: input.sessionID, messages: all }),
          summarizeMessage({ messageID: input.messageID, messages: all }),
        ]);
      } catch (error) {
        log.warn(() => ({
          message: 'session summarization failed',
          hint: 'The turn is unaffected; only the session summary is missing',
          sessionID: input.sessionID,
          messageID: input.messageID,
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        }));
      }
    }
  );

  async function summarizeSession(input: {
    sessionID: string;
    messages: MessageV2.WithParts[];
  }) {
    const files = new Set(
      input.messages
        .flatMap((x) => x.parts)
        .filter((x) => x.type === 'patch')
        .flatMap((x) => x.files)
        .map((x) => path.relative(Instance.worktree, x))
    );
    const diffs = await computeDiff({ messages: input.messages }).then((x) =>
      x.filter((x) => {
        return files.has(x.file);
      })
    );
    await Session.update(input.sessionID, (draft) => {
      draft.summary = {
        additions: diffs.reduce((sum, x) => sum + x.additions, 0),
        deletions: diffs.reduce((sum, x) => sum + x.deletions, 0),
        files: diffs.length,
      };
    });
    await Storage.write(['session_diff', input.sessionID], diffs);
    Bus.publish(Session.Event.Diff, {
      sessionID: input.sessionID,
      diff: diffs,
    });
  }

  async function summarizeMessage(input: {
    messageID: string;
    messages: MessageV2.WithParts[];
  }) {
    const messages = input.messages.filter(
      (m) =>
        m.info.id === input.messageID ||
        (m.info.role === 'assistant' && m.info.parentID === input.messageID)
    );
    const msgWithParts = messages.find((m) => m.info.id === input.messageID)!;
    const userMsg = msgWithParts.info as MessageV2.User;
    const diffs = await computeDiff({ messages });
    userMsg.summary = {
      ...userMsg.summary,
      diffs,
    };
    await Session.updateMessage(userMsg);

    // Skip AI-powered summarization if disabled
    // See: https://github.com/link-assistant/agent/issues/217
    if (config.history || !config.summarizeSession) {
      log.info(() => ({
        message: 'session summarization disabled',
        hint: 'Enable with --summarize-session flag (enabled by default) or AGENT_SUMMARIZE_SESSION=true',
      }));
      return;
    }

    const assistantMsg = messages.find((m) => m.info.role === 'assistant')!
      .info as MessageV2.Assistant;

    // Summarization keeps a conversation inside a context window. A model that
    // declares it has none has nothing to summarize for, so the secondary call
    // is skipped rather than spent — an integrator running such a model no
    // longer has to pass --no-summarize-session.
    // See: https://github.com/link-assistant/agent/issues/307
    const baseModel = await Provider.getModel(
      assistantMsg.providerID,
      assistantMsg.modelID
    ).catch(() => null);
    if (baseModel && ModelsDev.hasUnlimitedContext(baseModel.info)) {
      log.info(() => ({
        message: 'session summarization skipped for an unlimited-context model',
        hint: 'The model declares `unlimited: true` (or `limit.context: null`); the diff stat is still recorded',
        providerID: assistantMsg.providerID,
        modelID: assistantMsg.modelID,
      }));
      return;
    }

    // Use the compaction model (--compaction-model, e.g. gpt-5-nano) for summarization
    // to avoid doubling rate-limit pressure on the main model.
    // If the compaction model is unavailable, fall back to the main model.
    // See: https://github.com/link-assistant/agent/issues/223
    const compactionModel = userMsg.compactionModel;
    let model: Awaited<ReturnType<typeof Provider.getModel>> | null = null;

    if (compactionModel && !compactionModel.useSameModel) {
      model = await Provider.getModel(
        compactionModel.providerID,
        compactionModel.modelID
      ).catch(() => null);
      if (model) {
        log.info(() => ({
          message: 'loading model for summarization',
          providerID: model!.providerID,
          modelID: model!.modelID,
          hint: 'Using compaction model to reduce rate-limit pressure on main model',
          mainModelID: assistantMsg.modelID,
        }));
      }
    }

    if (!model) {
      // Fall back to the main model if compaction model is not configured or unavailable
      log.info(() => ({
        message: 'loading model for summarization',
        providerID: assistantMsg.providerID,
        modelID: assistantMsg.modelID,
        hint: compactionModel
          ? 'Compaction model unavailable, falling back to main model'
          : 'Using same model as --model (no compaction model configured)',
      }));
      model = baseModel;
    }
    if (!model) {
      log.info(() => ({
        message: 'could not load model for summarization, skipping',
        providerID: assistantMsg.providerID,
        modelID: assistantMsg.modelID,
      }));
      return;
    }

    if (isVerbose()) {
      log.info(() => ({
        message: 'summarization model loaded',
        providerID: model.providerID,
        modelID: model.modelID,
        npm: model.npm,
        contextLimit: model.info.limit.context,
        outputLimit: model.info.limit.output,
        reasoning: model.info.reasoning,
        toolCall: model.info.tool_call,
      }));
    }

    const textPart = msgWithParts.parts.find(
      (p) => p.type === 'text' && !p.synthetic
    ) as MessageV2.TextPart;
    if (textPart && !userMsg.summary?.title) {
      const titleMaxTokens = model.info.reasoning ? 1500 : 20;
      const systemPrompts = SystemPrompt.title(model.providerID);
      const userContent = `
              The following is the text to summarize:
              <text>
              ${textPart?.text ?? ''}
              </text>
            `;

      if (isVerbose()) {
        log.info(() => ({
          message: 'generating title via API',
          providerID: model.providerID,
          modelID: model.modelID,
          maxOutputTokens: titleMaxTokens,
          systemPromptCount: systemPrompts.length,
          userContentLength: userContent.length,
          userContentTokenEstimate: Token.estimate(userContent),
          userContentPreview: userContent.substring(0, 500),
        }));
      }

      const result = await generateText({
        ...completionSettings({
          model,
          sessionID: userMsg.sessionID,
          overrides: userMsg.completion,
          maxOutputTokens: titleMaxTokens,
        }),
        // The system prompt belongs in `instructions`, not in `messages`: the AI SDK
        // warns that a system message inside `messages` enables prompt
        // injection, and providers are free to treat it as ordinary content.
        instructions: systemPrompts.map((content) => ({
          role: 'system' as const,
          content,
        })),
        messages: [
          {
            role: 'user' as const,
            content: userContent,
          },
        ],
        headers: model.info.headers,
        model: model.language,
      }).catch((err) => {
        // A provider that resolves a model but errors on the request must cost
        // the run its title, not its exit status.
        // See: https://github.com/link-assistant/agent/issues/304
        log.warn(() => ({
          message: 'title API call failed',
          providerID: model.providerID,
          modelID: model.modelID,
          error: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : undefined,
        }));
        return undefined;
      });

      if (result) {
        if (isVerbose()) {
          log.info(() => ({
            message: 'title API response received',
            providerID: model.providerID,
            modelID: model.modelID,
            titleLength: result.text.length,
            usage: result.usage,
          }));
        }
        log.info(() => ({ message: 'title', title: result.text }));
        userMsg.summary.title = result.text;
        await Session.updateMessage(userMsg);
      }
    }

    if (
      messages.some(
        (m) =>
          m.info.role === 'assistant' &&
          m.parts.some(
            (p) => p.type === 'step-finish' && p.reason !== 'tool-calls'
          )
      )
    ) {
      let summary = messages
        .findLast((m) => m.info.role === 'assistant')
        ?.parts.findLast((p) => p.type === 'text')?.text;
      if (!summary || diffs.length > 0) {
        // Pre-convert messages to ModelMessage format (async in AI SDK 6.0+)
        const modelMessages = await MessageV2.toModelMessage(messages, {
          providerID: model.providerID,
          modelID: model.modelID,
        });
        const conversationContent = JSON.stringify(modelMessages);

        if (isVerbose()) {
          log.info(() => ({
            message: 'generating body summary via API',
            providerID: model.providerID,
            modelID: model.modelID,
            maxOutputTokens: 100,
            conversationLength: conversationContent.length,
            conversationTokenEstimate: Token.estimate(conversationContent),
            messageCount: modelMessages.length,
            diffsCount: diffs.length,
            hasPriorSummary: !!summary,
          }));
        }

        const result = await generateText({
          model: model.language,
          maxOutputTokens: 100,
          ...(userMsg.completion &&
            completionSettings({
              model,
              sessionID: userMsg.sessionID,
              overrides: userMsg.completion,
              maxOutputTokens: 100,
            })),
          messages: [
            {
              role: 'user',
              content: `
            Summarize the following conversation into 2 sentences MAX explaining what the assistant did and why. Do not explain the user's input. Do not speak in the third person about the assistant.
            <conversation>
            ${conversationContent}
            </conversation>
            `,
            },
          ],
          headers: model.info.headers,
        }).catch((err) => {
          if (isVerbose()) {
            log.warn(() => ({
              message: 'body summary API call failed',
              providerID: model.providerID,
              modelID: model.modelID,
              error: err instanceof Error ? err.message : String(err),
              stack: err instanceof Error ? err.stack : undefined,
            }));
          }
          return undefined;
        });
        if (result) {
          if (isVerbose()) {
            log.info(() => ({
              message: 'body summary API response received',
              providerID: model.providerID,
              modelID: model.modelID,
              summaryLength: result.text.length,
              usage: result.usage,
            }));
          }
          summary = result.text;
        }
      }
      userMsg.summary.body = summary;
      log.info(() => ({ message: 'body', body: summary }));
      await Session.updateMessage(userMsg);
    }
  }

  export const diff = fn(
    z.object({
      sessionID: Identifier.schema('session'),
      messageID: Identifier.schema('message').optional(),
    }),
    async (input) => {
      return Storage.read<Snapshot.FileDiff[]>([
        'session_diff',
        input.sessionID,
      ]).catch(() => []);
    }
  );

  async function computeDiff(input: { messages: MessageV2.WithParts[] }) {
    let from: string | undefined;
    let to: string | undefined;

    // scan assistant messages to find earliest from and latest to
    // snapshot
    for (const item of input.messages) {
      if (!from) {
        for (const part of item.parts) {
          if (part.type === 'step-start' && part.snapshot) {
            from = part.snapshot;
            break;
          }
        }
      }

      for (const part of item.parts) {
        if (part.type === 'step-finish' && part.snapshot) {
          to = part.snapshot;
          break;
        }
      }
    }

    if (from && to) return Snapshot.diffFull(from, to);
    return [];
  }
}
