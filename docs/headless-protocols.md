# Headless protocols

The Bun CLI can use one agent's tools with another agent's event format.
Omit the preset flags to keep the existing tools, prompts and OpenCode-style
CLI output. Existing Claude stream-json commands also keep their behavior.

## Try a stream offline

```sh
printf '%s\n' '{"type":"prompt","id":"a","message":"first"}' \
              '{"type":"follow_up","id":"b","message":"second"}' |
  agent --dry-run --protocol pi --tool-preset pi

printf '%s\n' '{"input":[{"type":"text","text":"hello"}]}' |
  agent --dry-run --protocol codex --tool-preset opencode

agent run --dry-run --protocol unified-pi --format lino "hello"
agent tools --tool-preset codex
```

Dry runs use the local echo model. For a real run remove `--dry-run` and
choose a provider with `--model provider/model`. The free Kilo default may
use prompts for training. Use an appropriate provider for sensitive data.
Only accept input from trusted callers. A prompt can request local attachments,
choose a model and run tools under the process's permissions. Use
`--read-only`, `--disable-tools` and the [permission controls](stdin-mode.md)
to limit tool use.

## Choose a protocol

| `--protocol` | Input examples | Output contract |
| --- | --- | --- |
| `opencode` | `{"parts":[{"type":"text","text":"hello"}]}` | Noninteractive run events with timestamp, sessionID and part. Append successive text or reasoning suffixes. Tool results are terminal. |
| `codex` | `{"method":"turn/start","params":{"input":[{"type":"text","text":"hello"}]}}` | Exec JSONL. One thread with multiple turns. Replace each item by ID on update or completion. Completed turns include usage. Fatal errors end in turn.failed. |
| `pi` | `{"id":"1","type":"prompt","message":"hello"}` | RPC response with command and ID, then agent, turn, message and tool execution events. Read assistantMessageEvent for deltas or the message snapshot for accumulated content. |
| `unified`, `unified-opencode` | Any of the above | Agent's complete OpenCode-style event stream, including input, routing, deltas, completed parts, tool state, warnings, structured output, errors and session_idle. |
| `unified-codex`, `unified-pi` | Any of the above | Native events plus the original Agent event under `agent` when mapped. Events with no native equivalent pass through at top level. |

These are headless prompt and event interfaces. Codex uses exec output even
for turn/start input. There is no app-server handshake, TUI, PTY or upstream
extension host. The selected protocol handles both direct and HTTP execution.
`--json-standard codex`, `pi` and the unified names are aliases.
`--json-standard opencode` retains the legacy output including startup
records. Use `--protocol opencode` for the upstream-only projection.

For unified streams, read `frame.agent ?? frame` and select the event types
you want. A single source event may also produce native lifecycle records.
Concatenate `text_delta.delta` or read the completed `text.part.text` once.
Use the same rule for reasoning. A failed tool is a result the model can
recover from. A session error ends a turn. Schema-validated answers are
returned as text and also as `structured_output.output` in unified mode.
Unified `input` includes the raw line and parsed object with extension fields.
Treat the stream as sensitive. Verbose mode includes diagnostics in unified
output.

## Framing and controls

Write one UTF-8 record per line. A final newline is optional. Prompts passed
with `-p` or `run` are literal text. On stdin the default accepts plain
lines and JSON. Use `--input-format stream-json` for strict JSON lines.
Use `--wire-format lino` for Links Notation in both directions or select
`--input-format lino` and `--output-format lino` independently. With no
protocol specified, a wire format or Lino input selects unified mode.
The answer schema (`--json-schema` or `--lino-schema`) is independent.

```sh
bun -e 'import {encodeLine} from "lino-objects-codec"; console.log(encodeLine({obj:{message:"hello"}}))' |
  agent --dry-run --protocol unified-codex --wire-format lino
```

For a live round trip from a checkout, run
`node examples/stream-lino.mjs pi` after installing dependencies in `js/`.
The [Node client](../examples/stream-lino.mjs) sends a second prompt after
the first answer and closes stdin only after the second answer. Replace
`pi` with `opencode` or `codex` to try another event format.

Decode each output line with `decodeLine({notation: line})` from the same
package. Consume stdout and stderr concurrently. Validation failures are
reported on stderr or as a correlated Pi error response. Following frames
can still run. The process exits nonzero if any request failed.

A prompt accepts `parts`, `input`, `message` or `content`. Parts can include
text, files, agent references or subtasks. Codex text, image and local media
inputs and Pi image blocks are translated to Agent parts. Actual media
support depends on the model. A bare string or an array of inputs works too.
Use the following fields at the prompt level, inside Codex `params`, or in
`agentOptions` for Agent-specific options.

- `model` accepts `provider/model` or `{providerID, modelID}`. The session is
  selected at startup by `--resume`, `--continue` and `--no-fork`.
- `agent`, `messageID`, `tools`, `system`, `appendSystem`, `noReply`,
  `temperature`, `completion`, `compactionModel` and `structuredOutput` use
  the [session prompt schema](../js/src/session/prompt.ts). CLI tool denials
  always apply. Unknown metadata is preserved in the unified input record.
- `effort` or `reasoningEffort` and `maxOutputTokens` set completion options.
  `outputSchema` selects JSON schema validation.

```json
{"type":"prompt","message":"Check the result","agentOptions":{"system":"Be concise","tools":{"bash":false},"temperature":0}}
```

Send additional frames without closing stdin. Each ordinary prompt waits
for earlier work to finish. `steer`, `turn/steer` and a Pi prompt with
`streamingBehavior` set to `steer` take priority at the next model step.
In Pi, `follow_up` starts another turn in the same run after the current
turn finishes. Native Pi emits the assistant message before tool execution
and retains the latest progress per tool. Unified events also expose
intermediate progress as it arrives. `clear_queue` removes queued prompts.
`abort`, `interrupt` and `turn/interrupt` cancel the current turn.
A `system` frame with `message` changes instructions for later prompts.
When approval is enabled every projection can emit `permission_request`.
Reply with `{"type":"permission_response","permissionID":"…","response":"once"}`
or use `always` or `reject`. EOF rejects outstanding approvals and drains
accepted work. Each line is limited to 16 Mi UTF-16 code units. At most
256 prompts and 32 Mi code units can wait. Pace input using turn endings.

## Choose tools and prompts

| `--tool-preset` | Built-ins |
| --- | --- |
| `current` | Existing registry, including batch, list, code search and todo read |
| `opencode` | bash, read, glob, grep, edit, write, task, webfetch, websearch, todowrite, apply_patch |
| `codex` | exec_command, write_stdin, apply_patch, update_plan, view_image, web_search |
| `pi` | read, bash, edit, write |

Use `LINK_ASSISTANT_AGENT_TOOL_PRESET` to set a default. Project and MCP
tools are registered separately. Inspect the actual parameter schemas with
`agent tools --tool-preset pi`. Pi line offsets start at one and bash timeouts
are in seconds. Pi edit accepts an array of disjoint `oldText` and `newText`
edits against the original file. Codex commands use pipes. Pass a returned
`session_id` and `chars` to `write_stdin` in the same session, or poll with
an empty string. Collect completed jobs to release their slots.

`--prompt-preset current` preserves provider and project defaults. New tool
presets default to `minimal`. Select `empty` to omit base instructions.
`--system-message` or `--system-message-file` replaces the base. Append with
`--append-system-message` or `--append-system-message-file`. Required
provider authentication headers still apply.

## Diagnose a stalled stream

Set `LINK_ASSISTANT_AGENT_TRACE_STREAM=1` to log input, turn, snapshot and
output milestones to stderr. Trace entries contain stage names, timestamps
and optional sizes. They omit the prompt and tool contents. The default is
off. For the example client, `DEBUG_DUPLEX=1` also shows received event
types on stderr.
