# Headless agent cores, issue 344

[Issue](https://github.com/link-assistant/agent/issues/344) ·
[PR](https://github.com/link-assistant/agent/pull/358) ·
[User guide](../../../../../../docs/headless-protocols.md)

## Evidence and scope

The [issue snapshot](issue.txt) contained the full request. The issue had
no comments or required sub-issues when collected. The prepared draft had
no conversation, inline review comments or reviews. The target is the Bun
CLI, which owns the working provider, tool and session loops. The separate
Rust CLI scaffold shares model defaults. The boundary is the active
noninteractive feature set, including approvals, streaming input, streaming
output and tools. Upstream apps also implement unrelated UI, account,
workspace, extension and server management. Those are outside this boundary.

The [extraction manifest](cores.json) records the three upstream revisions,
20 source paths, line counts and SHA-256 digests. From the repository root,
run `python3 experiments/extract-344.py /tmp/agent-cores` to retrieve the
sources and compare the resulting manifest with Git. Pass `--latest` to
inspect newer default branches. Keep the source extracts in the cache.
Review changes to the contracts before updating the pins and tests.

The [registry survey](libraries.txt) records npm package versions and
descriptions seen during the investigation. The Codex SDK, OpenCode SDK and
Pi agent core each offer useful native consumers or runtimes. Invoking three
runtimes would give each its own provider selection, tool authorization,
history and cancellation behavior. Instead the existing session loop remains
authoritative. The adapters translate at the CLI boundary. Reusing
`lino-objects-codec` for the transport and `command-stream` for subprocesses
also keeps the same escaping, cancellation and platform behavior as the rest
of Agent. No additional production dependency is needed.

## Upstream findings

- [OpenCode run](https://github.com/anomalyco/opencode/blob/7daf7e7199f6a716636d9d0b8df023229cc12de8/packages/cli/src/run/noninteractive.ts)
  lines 453–559 project text suffixes and terminal tool state. Sending a
  full snapshot after every suffix duplicates visible text. Agent emits the
  suffix once for strict OpenCode and retains the snapshot and delta as
  separate records in unified mode. The upstream coordinator serializes
  work per session. Both Agent transports now drain one pending queue.
- [Codex exec events](https://github.com/openai/codex/blob/cfbdbdcc4a6308425c91e70d30fca332f1bdd530/codex-rs/exec/src/exec_events.rs)
  distinguish a thread, a user turn and items. A model can perform several
  steps while answering one prompt. Ending the turn at each step would lose
  tool recovery and usage. Sum step counters, keep IDs stable across item
  updates and finish only after the prompt settles. The upstream input enum
  describes text, media, skill and mention parts. The exec interface has
  no bidirectional session protocol of its own, so the adapter also accepts
  turn/start, turn/steer and turn/interrupt envelopes over the same pipe.
- [Pi agent loop](https://github.com/earendil-works/pi/blob/58ac65df2476a35430267a9d0c77fb9f9cb9a5a4/packages/agent/src/agent-loop.ts)
  lines 127–315 distinguish steering at model boundaries from follow-up
  work. Its RPC types define command IDs and acknowledgements. Validate
  before acknowledging. Insert a steering message into history before the
  next model call, without starting another loop. Separate message updates
  from tool execution and retain the current run's messages for agent_end.
  The coding prompt defaults to read, bash, edit and write. The edit tool
  matches against the original text so replacements cannot alter later
  matches in the same call.
- The OpenCode bounded HTTP reader, Codex shell and plan specs and Pi edit
  definitions are indexed in the manifest. Agent reuses its existing
  capabilities for authorization. Bounded pipes replace interactive terminals.
  Use ordered file locks, validate every patch destination before writing,
  recheck snapshots after approvals, and use exclusive creation for additions
  and move targets. Filesystem failures after writing starts cannot be
  rolled back as a transaction across multiple files.

## Requirements, decisions and checks

Paths below are relative to `js/` unless otherwise specified.

| Issue requirement | Implementation plan and decision | Verification |
| --- | --- | --- |
| Fresh extraction and integration from all three projects | Pin and compare upstream inputs, events, run coordination and tools. Adapt them to one session loop. | Reproducible extraction above, source index and native event assertions in `tests/protocol-presets.ts` |
| Reliability, efficiency and bounded memory | Remove duplicate callback queue storage and polling. Decode UTF-8 across chunks. Bound frames, pending work, subprocess output and HTTP buffering. Release timers, listeners, readers and instance jobs. Respect stdout drain during streamed updates. | `tests/stream-lifetime.js`, `tests/input-queue.js`, `tests/mcp-reliability.ts`, shell ownership and disposal tests |
| Tool edge cases and ease of use | Keep the current registry, register OpenCode headless tools and apply_patch, Codex command pipes, plans, images, search and patches, and Pi's four coding tools. Keep aliases under the same denials. Expose their schemas through the tools command. | `tests/tool-presets.ts` covers membership, read-only mode, existing and dangling patch targets, EOF, CRLF, BOM, overlapping edits, command input and ownership. `tests/structured-output.ts` checks actual model requests and failed read recovery. |
| Minimal replaceable prompts | Select current, minimal or empty. Allow literal and file overrides, append instructions and accept per-request system changes. Preserve required authentication headers. | Mock gateway in `tests/structured-output.ts` inspects system content and per-frame overrides. |
| Preserve current tools and format by default, no TUI | Opt in separately to a protocol and a tool preset. Keep legacy OpenCode, Claude and Lino modes. Exclude UI tools and terminal emulation. | Existing CLI and format tests plus `tests/tool-presets.ts` and mixed tool/protocol tests |
| Match native input and output and support full unified projections | Normalize requests to SessionPrompt.PromptInput. Map each active event. In unified mode keep original input, extension fields and unmapped outputs, and attach mapped source events to native frames. | `tests/protocol-presets.ts` checks strict events, usage, tool results, MCP, validation, unknown fields and all three unified bases. Mock provider checks decoded inline files and disabled tools. |
| Stream JSON and Links Notation in both directions | Use one record per line. Keep generation, answer schema and transport encoding independent. Allow multiple requests, live controls, malformed-line recovery and final unterminated lines on direct and HTTP paths. | Subprocess round trips with multiline Unicode, JSON and Lino errors, queued prompts, steer, clear_queue, abort and subsequent work |
| Make configuration discoverable, collect research, plan and deliver in one PR | Publish CLI help, examples, this matrix, evidence and release fragments. | [Guide](../../../../../../docs/headless-protocols.md), `agent tools --tool-preset pi`, change and size checks in CI |

## Reproduction and limits

1. From `js/`, run `bun test ./tests/stream-lifetime.js`. Before the fix
   the injected reader missed the stream and timed out. The bounded reader
   retained a reused source buffer, yielding [3,3,3] instead of [1,2,3].
   A callback also left already consumed messages in a second queue.
   The tests now assert the exact bytes, zero retained frames, released
   reader lock, split Unicode and recovery after an oversized line.
2. Pipe prompt, abort and another prompt together to `agent --dry-run
   --protocol pi`. An early cancellation previously failed before an
   assistant existed. The regression checks for an aborted assistant, clean
   stderr and a second successful response. A failed turn still sets a
   nonzero exit status.
3. Run `bun test ./tests/protocol-presets.ts ./tests/tool-presets.ts
   ./tests/structured-output.ts ./tests/mcp-reliability.ts` for the
   subprocess, tool and provider cases. Tests use the echo model, a local
   mock gateway and fixture servers. On [Windows](https://github.com/link-assistant/agent/actions/runs/52933260191/job/163881482974)
   all three Bun-to-Bun open-pipe cases timed out (workflow log lines 9307–9313)
   while closed input passed. Use the independent Node client in
   `examples/stream-lino.mjs` to hold stdin open through both answers
   and verify the Bun CLI under the same deadline on all three platforms.
   Patch tests include a valid change followed by a malformed one and a
   move of a file without a final newline. Previously the first change
   could be applied alone and a move could add a newline. The tests now
   verify rejection before writing and byte preservation on a move.
   These checks detect specific leaks and edge cases. They cannot establish a universal bound on provider
   libraries, intentional session history or every future upstream version.

During verification the [drift check](https://github.com/link-assistant/agent/actions/runs/52929624177)
reported the default free Ultra route missing (log lines 279–281). The
[provider snapshot](kilo.json) records the two remaining free routes out
of 482 advertised models. Super VL supplies tools, image input and a
million-token context. Keep the old aliases with a warning and update the
default and compaction cascade in both CLIs. Kilo marks the free model as
eligible for training on prompts. The replacement passes the live catalogue
checks without falling back to a paid model.

## Windows input pipe investigation

To reproduce, run `node examples/stream-lino.mjs pi` from a Git checkout
with Bun on PATH. Keep stdin open until both answers arrive. The original
test and [independent Node client](https://github.com/link-assistant/agent/actions/runs/52934707059/job/163886440318)
both stalled on Windows. The [trace](https://github.com/link-assistant/agent/actions/runs/52935818901/job/163890068286)
showed the first input and Pi's startup events reaching the client. No
first step arrived. In the session processor, the first step waits for
a Git snapshot. [Bun Shell](https://github.com/oven-sh/bun/blob/bun-v1.5.0/src/runtime/shell/interpreter.rs#L482-L502)
duplicates stdin and [passes it to subprocesses](https://github.com/oven-sh/bun/blob/bun-v1.5.0/src/runtime/shell/IO.rs#L31-L35).
This gave the snapshot commands access to the pending protocol pipe.

Spawn Git with an argument array, explicitly ignore stdin for snapshots
and file listing, and drain output and errors concurrently. Keep streaming
the numstat output for large repositories. The [Windows rerun](https://github.com/link-assistant/agent/actions/runs/52937158087/job/163894511128)
showed Git finishing before each response. The same two-answer tests
finished in 1.27 s, 1.14 s and 1.11 s respectively for OpenCode, Codex
and Pi with the original 15 s limit. All 1,301 Windows tests passed.
`tests/snapshot.ts` exercises the separate Git object store and
`tests/tool_grep.js` checks the shared line reader's caller.
