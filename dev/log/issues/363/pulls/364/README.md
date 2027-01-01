# Rolling conversation history, issue 363

[Issue](https://github.com/link-assistant/agent/issues/363) · [Pull request](https://github.com/link-assistant/agent/pull/364) · [CLI guide](../../../../../../js/README.md#file-linked-conversation-history)

## Scope and observations

The [issue snapshot](issue.txt) contains the complete request. At collection on
2027-01-01 the issue had zero comments and zero sub-issues. The draft PR had
zero conversation comments, inline comments and reviews. The baseline was
4571ad6. As in [the headless protocol PR](https://github.com/link-assistant/agent/pull/358),
the Bun CLI owns the actual model loop, including HTTP, direct, streaming
and one-shot input. Rust's CLI scaffold has no corresponding model history
loop. [PR 308](https://github.com/link-assistant/agent/pull/308) documents
how secondary model calls interact with provider choice and unlimited
context. History mode needs to account for those calls too.

In the original session loop, `MessageV2.filterCompacted` stops at a
completed summary. Exporting that view loses earlier stored messages.
`SessionCompaction.isOverflow` may enqueue a summary before generation.
The processor can separately request compaction after a provider error,
and pruning subsequently hides old tool results on replay. Changing just
the percentage or disabling the first check leaves those paths active.
Session summaries also make separate AI calls. The new mode reads ordered
`Session.messages` before inserting transient reminders, bypasses the
compaction cascade and pruning, and keeps diff statistics while skipping
the AI summary. A provider overflow surfaces as an error.

## Online evidence and design choices

- [OpenAI's prompt caching guidance](https://developers.openai.com/api/docs/guides/prompt-caching)
  describes reuse of a matching prefix. A changing path, timestamp or
  message count in the first instruction would invalidate it. Keep the
  path fixed for each session and projection. In reset mode, replay
  boundaries from ordered messages so resume needs no volatile cursor.
  Between resets the model receives the previous prefix plus new content
  when instructions and tools stay unchanged. No cache hit is guaranteed.
- [LangChain trim_messages](https://reference.langchain.com/python/langchain-core/messages/utils/trim_messages)
  provides a last-message trimming strategy and describes ordering
  constraints. An independent slice of SDK messages could leave a tool
  result without its call. Budget Agent's stored messages, each of which
  already owns calls, results and attachments. If a suffix starts with an
  assistant, add a short user continuation for providers expecting a user
  first. Keep the actual next input after clearing history so a model can
  answer even when the request itself crosses the threshold.
- The [registry survey](libraries.tsv) records package names, versions,
  descriptions and repositories from npm's latest endpoints. LangChain
  would need separate adapters for Agent's parts and reset boundaries.
  Vercel AI already converts the selected records to provider messages.
  The existing Links Notation codec handles one-line escaped Unicode
  records. The GPT tokenizer targets particular vocabularies. Re-tokenizing
  the entire unbounded transcript each step would be expensive, especially
  for other model families. Use Agent's lightweight character estimate
  for rolling, including fixed instructions and tool definitions. Leave
  the original compaction token counting unchanged.
- [OpenCode v1](https://github.com/anomalyco/opencode/blob/1ef0f63788ad88d238dcbd9dcccc24136859dd84/packages/schema/src/v1/session.ts#L332-L490)
  distinguishes user and assistant info and typed parts. Keep the existing
  `{info, parts}` shape and extension data in unified mode. Strict OpenCode
  maps assistant mode to agent and structured output to structured.
- [Codex's rollout writer](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/rollout/src/recorder.rs#L2343-L2378)
  timestamps the flattened record. Its [response items](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/protocol/src/models.rs#L1150-L1295)
  distinguish message, reasoning, function call and output. Serialize
  arguments as JSON strings and correlate results by call ID.
- [Pi's session manager](https://github.com/earendil-works/pi/blob/0bf1039d2114805fbbc88d9f5493b70205f55398/packages/coding-agent/src/core/session-manager.ts#L41-L68)
  uses a v3 header followed by entries with IDs, parent IDs and ISO times.
  Emit a linear chain for the current branch with separate tool results.
  Unified Pi and Codex attach each original message once. These files
  describe conversation content. They do not replace upstream application
  databases, credentials, branch metadata or Agent's own resume storage.

An append-only event log could reduce sequential writes but would need
replay rules for edits, partial tokens, retries, forks and reverts. Instead,
serialize the current transcript in batches into a private sibling file and
rename it atomically. A reader sees a consistent snapshot. A failed write
stops the request instead of advertising an incomplete file. Cost is linear
in stored transcript size per refresh, including reading the session back
into memory. Large transcripts still consume disk and local processing
time. Only the provider window is bounded. Session deletion clears all its
projections.

## Requirements, plan and verification

Paths below are relative to `js/`.

| Requirement | Chosen implementation | Evidence |
| --- | --- | --- |
| Optional mode without compaction, preserve existing behavior | Gate model selection, overflow handling, pruning and AI summaries on the explicit CLI switch. Keep system overrides and required Anthropic header. | `tests/structured-output.ts` inspects HTTP system text, counts requests and returns a provider context error. Existing compaction and CLI tests exercise defaults. |
| First message links the entire conversation | Use Agent's supported system channel. Save before calls and at completion. Include prior sessions and use separate fork IDs. | The mock gateway opens the URL at each call. The actual read tool retrieves an evicted word. `tests/provider-session-id.ts` checks opt-in on resume, fork isolation and absence of files by default. |
| Continuous rolling, configurable percentage, minimum and maximum | Accumulate whole records newest first until the next exceeds the target, except for the explicit floor. Apply a hard count cap. | `tests/history-file.ts` uses five records costing five estimated tokens each. With 40 context tokens, 50% target and ten fixed tokens, exactly two remain. It also checks bounds, unlimited context and invalid settings. |
| Reset rolling and cache-friendly appends | Clear history to the stable link at the threshold, then append the pending input. Clear a threshold-filling completed reply before the next user. | Unit tests replay repeated boundaries. Four mock turns with a cap of four records produce user windows of one, two, one, two. The test compares complete request prefixes. |
| JSON, JSONL and Links Notation | Encode the same records as a JSON array or independent JSON or Lino lines. | Round trips include Unicode, embedded newline, quotes, reasoning and tool data. A multi-batch write checks large records, replacement, file mode and cleanup. |
| Codex, OpenCode, Pi and default OpenCode Unified | Select record mapping independently of CLI wire format. Reuse existing protocol names and Pi usage counters. | Tests assert call/result IDs, Pi parent links, unified originals, default JSONL, Codex JSON with Pi input, and Pi Lino with normal CLI input. |
| Gather data, compare existing components, plan and deliver together | Keep the request, research, this matrix, implementation, automated tests, user guide and minor changeset in PR 364. | Reproduce below and inspect the linked PR. |

## Reproduce

From `js/` after `bun install --frozen-lockfile`, run

```sh
bun test ./tests/history-file.ts ./tests/structured-output.ts ./tests/provider-session-id.ts ./tests/compaction-model.ts ./tests/cli_options.ts
printf 'one\ntwo\n' | bun src/index.js --dry-run --no-auto-merge-queued-messages \
  --conversation-history-as-a-file-link --conversation-history-max-messages 1
```

The focused run passed 113 tests and 352 assertions locally. The dry run
uses echo and writes four records. The first user message is outside the
second request window but remains in the transcript. The mock gateway
tests exercise actual model requests without sending conversations to a
remote service.
