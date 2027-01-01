# Conversation checkpoints and file-linked history

[Issue 365](https://github.com/link-assistant/agent/issues/365) · [PR 368](https://github.com/link-assistant/agent/pull/368) · [Usage](../../../../../../js/README.md#compaction-checkpoints)

## Evidence collected on 2027-01-01

The [full request](issue.txt) had no comments or sub-issues. The initial
PR had no conversation comments, inline comments or reviews. The linked
[issue 363](https://github.com/link-assistant/agent/issues/363) was already
implemented by [PR 364](https://github.com/link-assistant/agent/pull/364).
Its [case study](../../../363/pulls/364/README.md) explains the two rolling
policies, the six transcript projections and the separate CLI transport.
This work follows that implementation in the Bun CLI. The Rust scaffold
parses compaction model settings but has no corresponding inference loop.

[Follow-up feedback](https://github.com/link-assistant/agent/pull/368#issuecomment-8279547881)
requires every behavior added by issues 363 and 365 to be opt-in. The
experimental status belongs in documentation and help. Use
`--conversation-summary` as the option name. Without these switches the
existing overflow recovery still runs, with no file link, checkpoint index
or running overview. With just the file link, rolling still skips compaction.

At e434f9f, requesting a file link caused the CLI to skip parsing the
compaction cascade. The prompt loop then read the entire session, bypassed
pending compaction tasks and skipped the token pressure check. The processor
reported a provider overflow as terminal. Enabling only the processor path
would queue a task the loop ignored. Enabling only the normal compaction path
would let the rolling window evict messages before the pressure check
triggered. Exporting just the compacted prompt would silently drop older
history. These are distinct decisions about storage, scheduling and input.

There was another interaction. A synthetic compaction request carried only the
base model, so a configured summarizer could be lost. The continuation used
the summarizer's model and default agent. Preserve the request settings through
both steps, consistent with [secondary model inheritance](https://github.com/link-assistant/agent/pull/308).
When a new input triggers rolling, exclude it from the summarizer and replay
it after the summary in model context. Leave it in chronological order in the
file. An in-flight tool turn instead uses the normal synthetic continuation.

## Alternatives and online research

The [registry sample](libraries.tsv) records package, latest version and
repository from npm on the collection date. No new dependencies are required.

- [Pi's compaction reference](https://github.com/earendil-works/pi/blob/b62f0886a3438ebdd72799dca63f1541477468c4/packages/coding-agent/docs/compaction.md)
  describes a persisted summary, a retained boundary and the previous summary
  as iterative context. Agent already has an ordered user compaction marker
  and assistant summary pair. Use the pair as the fixed prefix. Count its
  tokens but exclude it from the recent message cap, so even a cap of one
  leaves room for a pending request.
- [LangChain's summarization middleware](https://docs.langchain.com/oss/javascript/langchain/middleware/built-in)
  compresses older context while keeping recent messages. Text summarization
  can omit multimodal detail. Preserve the complete stored transcript as an
  independent projection. Reusing Agent's window also preserves tool call and
  result pairing, reset boundaries and CLI formats.
- [LangGraph persistence](https://docs.langchain.com/oss/javascript/langgraph/persistence)
  distinguishes thread checkpoints from cross-thread stores. A separate
  database or vector index would require synchronization on forks, reverts
  and deletion. Exact lookup by checkpoint number needs no embeddings.
  Store the mark on the assistant message. Derive an ordered JSONL file
  with the session's current message IDs using the existing atomic private
  writer. Each record can be read with a single line range in any CLI wire
  format. Deleted sessions use the same cleanup path as transcripts.
- The existing [AI SDK generateText API](https://ai-sdk.dev/docs/reference/ai-sdk-core/generate-text)
  supports cancellation. A separate, awaited request through the successful
  compaction model uses the previous overview and latest summary as data.
  This keeps the input independent of the number of earlier checkpoints.
  Re-summarizing the full transcript every turn would keep growing in cost
  and would violate the requested timing. Concatenation would grow without
  bound. The additional model call trades latency and possible information
  loss for a concise overview. The full transcript remains available for
  verifying details.

## Requirements, implementation plan and verification

All test paths below are relative to `js/tests`. The gateway tests use
loopback requests and simulated provider responses.

| Request | Implementation | Verification |
| --- | --- | --- |
| Combine the full link and auto-compaction | Resolve the link and auto-compaction separately. Export all stored messages before filtering. Trigger before rolling, on token pressure or on provider overflow. Continue skipping tool pruning with a link. | `structured-output.ts` covers continuous and reset, custom system text, a distinct compaction model, original input replay, the latest summary and the full file. `compaction-model.ts` and `session-reliability.ts` cover token and overflow paths. |
| Save checkpoints in the conversation for quick recall of any one | Mark only successful, complete, nonempty summaries when opted in. Link the numbered private JSONL index even without full history. | The read tool retrieves checkpoint 1 after checkpoint 2 and excludes checkpoint 2. `provider-session-id.ts` checks resume, regenerated IDs and independent forks. `history-file.ts` checks private writes, formats, projections and cleanup. |
| Experimentally update the entire conversation summary only after checkpoints | Await one overview call per successful compaction, including the first, independently of index creation. Store the result on that summary. Reuse the latest successful result as historical context. | `structured-output.ts` checks two updates, previous plus newest inputs, no extra calls on ordinary turns, overview alone, unsuccessful compaction, incomplete output and recovery after a failed overview. |
| Make all configurations possible | Four independent booleans with explicit negation. Keep the previous default for each link setting. Existing data can be recalled with auto-compaction off. | `cli_options.ts` parses all 16 explicit configurations. Gateway tests include link alone, link plus auto, neither file, index alone, overview alone, both opt-ins with auto off, and all enabled. The [CLI guide](../../../../../../js/README.md#compaction-checkpoints) lists defaults and examples. |
| Keep the new features off by default and flag experimental status in help | Use `--conversation-summary` for the experimental overview. Leave standalone compaction unchanged. | `cli_options.ts` checks the help text and defaults. `structured-output.ts` exercises provider overflow with all four switches omitted. |
| Collect data, evaluate libraries, plan and deliver together | Keep issue text, online evidence, this matrix, guide, code, automated tests and minor changeset in PR 368. | Reproduction and results below. |

## Reproduction and observations

From `js/` after `bun install --frozen-lockfile`, run

```sh
MODELS_DEV_API_JSON="$PWD/../docs/case-studies/issue-72/models-dev-api.json" \
  bun test ./tests/history-file.ts ./tests/structured-output.ts \
  ./tests/provider-session-id.ts ./tests/compaction-model.ts ./tests/cli_options.ts \
  ./tests/session-reliability.ts ./tests/secondary-model-inheritance.ts ./tests/unlimited-context.ts
```

The reset regression uses two inputs and a one-message cap. Against the
base source it observed two provider calls instead of three. With the
change it observes the first answer, compaction and final answer. The
third request contains the recap. The full focused run passed 186 tests
and 565 assertions. A first run without the local catalogue hit the
five-second test deadline in the existing cascade logging test. Supplying
the checked-in catalogue removed the network dependency and the isolated
test passed in under one second.

In the continuous test, five inputs with a cap of three produce the sequence
below. The checkpoint lookup makes the final tool round trip.

| Requests | Operation |
| --- | --- |
| 1–2 | Answer two turns with the base model. |
| 3–4 | Summarize the prior turns, then generate overview A. |
| 5–6 | Answer turns three and four with overview A. |
| 7–8 | Summarize the active segment, then combine its checkpoint with A to produce B. |
| 9–10 | With B in context, request the first checkpoint via the read tool and answer. |

Full history and checkpoint discovery scan session data. The index and
transcript are private snapshots on disk and can contain sensitive material.
The provider sees any linked paths and content read back. The running
overview is model-generated and may be stale after an update error. A
subsequent successful update uses the last good version. Neither the
overview nor the link guarantees that an oversized current request will fit.
