# @link-assistant/agent

**A minimal, public domain AI CLI agent compatible with OpenCode's JSON interface**

[![npm version](https://badge.fury.io/js/@link-assistant%2Fagent.svg)](https://www.npmjs.com/package/@link-assistant/agent)
[![License: Unlicense](https://img.shields.io/badge/license-Unlicense-blue.svg)](http://unlicense.org/)

> 🚨 **SECURITY WARNING: 100% UNSAFE AND AUTONOMOUS** 🚨
>
> This agent operates with **ZERO RESTRICTIONS** and **FULL AUTONOMY**:
>
> - ❌ **No Sandbox** - Complete unrestricted file system access
> - ❌ **No Permissions System** - No approval required for any actions
> - ❌ **No Safety Guardrails** - Can execute ANY command with full privileges
> - ⚠️ **Autonomous Execution** - Makes decisions and executes actions independently
>
> **ONLY use in isolated environments** (VMs, Docker containers) where AI agents can have unrestricted access. **NOT SAFE** for personal computers, production servers, or systems with sensitive data.

> ⚠️ **Bun-only runtime** - This package requires [Bun](https://bun.sh) and does NOT support Node.js or Deno.

> This is the JavaScript/Bun implementation. See also the [Rust implementation](../rust/README.md).

This is an MVP implementation of an OpenCode-compatible CLI agent, focused on maximum efficiency and unrestricted execution. We reproduce OpenCode's `run --format json` mode with:

- ✅ **JSON Input/Output**: Compatible with `opencode run --format json`
- ✅ **Plain Text Input**: Also accepts plain text messages (auto-converted to JSON format)
- ✅ **Flexible Model Selection**: Defaults to free Kilo Nemotron 3.5 Super VL (Kilo authentication recommended), supports every [models.dev](https://models.dev) provider OpenCode supports ([full list](../docs/providers.md)), OpenCode's subscription logins, [gpt4free](../docs/gpt4free.md), Pollinations, local servers, [Formal AI](../docs/formal-ai.md) and [Claude OAuth](../docs/claude-oauth.md), with [live model discovery](../docs/model-discovery.md)
- ✅ **No Restrictions**: Fully unrestricted file system and command execution access (no sandbox)
- ✅ **Minimal Footprint**: Built with Bun.sh for maximum efficiency
- ✅ **Full Tool Support**: 13 tools including websearch, codesearch, batch - all enabled by default
- ✅ **100% OpenCode Compatible**: All tool outputs match OpenCode's JSON format exactly
- ✅ **Internal HTTP Server**: Uses local HTTP server for session management (not exposed externally)
- ❌ **No TUI**: Pure JSON CLI interface only
- ❌ **No Sandbox**: Designed for VMs/containers where full access is acceptable
- ❌ **No LSP**: No Language Server Protocol support for diagnostics
- ❌ **No Permissions**: No permission system - full unrestricted access
- ❌ **No IDE Integration**: No IDE/editor integration features
- ❌ **No Plugins**: No plugin system
- ❌ **No Share**: No session sharing functionality
- ❌ **No External API**: Server runs only internally, not exposed to network
- ❌ **No ACP**: No Agent Client Protocol support

## Requirements

- [Bun](https://bun.sh) >= 1.0.0 (Node.js and Deno are NOT supported)

## Installation

### Step-by-step (recommended for first-time users)

```bash
# Step 1: Install Bun (skip if already installed)
curl -fsSL https://bun.sh/install | bash

# Step 2: Apply PATH changes (IMPORTANT — required before using bun)
source ~/.bashrc  # For Bash (default on most Linux systems)
# source ~/.zshrc  # For Zsh (default on macOS)

# Step 3: Verify Bun is installed
bun --version

# Step 4: Install the agent globally
bun install -g @link-assistant/agent

# Step 5: Verify the agent is installed
agent --version

# Step 6: Run for a test
echo "hi" | agent
```

### Quick install (if you already have Bun)

```bash
bun install -g @link-assistant/agent
```

### Local install (in your project)

```bash
bun add @link-assistant/agent
```

After global installation, the `agent` command will be available in any terminal session.

### Troubleshooting

**`bun: command not found` after installation:**

The Bun installer adds `~/.bun/bin` to your shell configuration file, but the change only takes effect after reloading it. Run:

```bash
source ~/.bashrc  # or source ~/.zshrc for Zsh
```

Or restart your terminal.

**`agent: command not found` after `bun install -g`:**

Global packages installed by Bun are placed in `~/.bun/bin`. If this directory is not in your PATH, the `agent` command won't be found. Ensure your shell configuration includes:

```bash
export BUN_INSTALL="$HOME/.bun"
export PATH="$BUN_INSTALL/bin:$PATH"
```

Then reload with `source ~/.bashrc` (or `~/.zshrc`), or restart your terminal.

**Still not working?**

Try reinstalling Bun from scratch:

```bash
rm -rf ~/.bun
curl -fsSL https://bun.sh/install | bash
source ~/.bashrc
bun install -g @link-assistant/agent
agent --version
```

## Uninstallation

### Uninstalling the Agent

```bash
# Remove the globally installed package
bun remove -g @link-assistant/agent

# Or if installed locally in your project
bun remove @link-assistant/agent
```

### Uninstalling Bun

If you need to completely remove Bun from your system:

```bash
# Remove the Bun binary and installation directory
rm -rf ~/.bun

# Remove the Bun cache (optional)
rm -rf ~/.bun/install/cache
```

After removing the `~/.bun` directory, you may also need to remove Bun from your shell configuration. Check and remove lines referencing `~/.bun/bin` from:

- `~/.bashrc`
- `~/.zshrc`
- `~/.config/fish/config.fish`

Or the corresponding configuration file for your shell.

## Usage

### Simplest Examples

**Plain text (easiest):**

```bash
echo "hi" | agent
```

**Simple JSON message:**

```bash
echo '{"message":"hi"}' | agent
```

**With custom model:**

```bash
echo "hi" | agent --model kilo/nemotron-3.5-super-vl-free
```

### More Examples

**Plain Text Input:**

```bash
echo "hello world" | agent
echo "search the web for TypeScript news" | agent
```

**JSON Input with tool calls:**

```bash
echo '{"message":"run command","tools":[{"name":"bash","params":{"command":"ls -la"}}]}' | agent
```

**Using different models:**

```bash
# Default model (free Nemotron 3.5 Super VL)
echo "hi" | agent

# Built-in free models (authenticate with agent auth login or KILO_API_KEY)
echo "hi" | agent --model kilo/nemotron-3.5-super-vl-free
echo "hi" | agent --model kilo/nemotron-3.5-lightning-free

# Formal AI local server
echo "hi" | agent --model formal-ai
echo "hi" | agent --model @link-assistant/formal-ai

# Premium models (OpenCode Zen subscription)
echo "hi" | agent --model opencode/sonnet        # Claude Sonnet 4.5
echo "hi" | agent --model opencode/haiku         # Claude Haiku 4.5
echo "hi" | agent --model opencode/opus          # Claude Opus 4.1
echo "hi" | agent --model opencode/gemini-3-pro  # Gemini 3 Pro

# Groq models (requires GROQ_API_KEY)
echo "hi" | agent --model groq/llama-3.3-70b-versatile  # Llama 3.3 70B
echo "hi" | agent --model groq/llama-3.1-8b-instant     # Llama 3.1 8B (fast)

# OpenRouter models (requires OPENROUTER_API_KEY)
echo "hi" | agent --model openrouter/anthropic/claude-sonnet-4  # Claude via OpenRouter
echo "hi" | agent --model openrouter/openai/gpt-4o              # GPT-4o via OpenRouter
echo "hi" | agent --model openrouter/meta-llama/llama-3.3-70b   # Llama via OpenRouter

# Anthropic direct (requires ANTHROPIC_API_KEY)
echo "hi" | agent --model anthropic/claude-sonnet-4-5  # Claude Sonnet 4.5
echo "hi" | agent --model anthropic/claude-opus-4-1    # Claude Opus 4.1

# Anthropic OAuth (requires Claude Pro/Max subscription)
agent auth login                                       # Select Anthropic > Claude Pro/Max
echo "hi" | agent --model anthropic/claude-sonnet-4-5  # Uses OAuth credentials

# Use existing Claude Code CLI credentials
echo "hi" | agent --use-existing-claude-oauth          # Reads from ~/.claude/.credentials.json

# Google Gemini (requires GOOGLE_API_KEY)
echo "hi" | agent --model google/gemini-3-pro          # Gemini 3 Pro
echo "hi" | agent --model google/gemini-2.5-flash      # Gemini 2.5 Flash

# GitHub Copilot (requires Copilot subscription)
agent auth login                                       # Select GitHub Copilot
echo "hi" | agent --model github-copilot/gpt-4o        # Uses Copilot
```

See [MODELS.md](../MODELS.md) for complete list of available models and pricing.
See [docs/formal-ai.md](../docs/formal-ai.md) for Formal AI local server setup.
See [docs/groq.md](../docs/groq.md) for Groq provider documentation.
See [docs/openrouter.md](../docs/openrouter.md) for OpenRouter provider documentation.
See [docs/claude-oauth.md](../docs/claude-oauth.md) for Claude OAuth provider documentation.

### Direct Prompt Mode

Use `-p`/`--prompt` to send a prompt directly without reading from stdin:

```bash
# Direct prompt (bypasses stdin)
agent -p "What is 2+2?"

# Useful in scripts
result=$(agent -p "Summarize: $(cat file.txt)")
```

### Session Resume

Resume or continue previous sessions:

```bash
# Continue the most recent session (creates a fork with new UUID by default)
echo "Continue where we left off" | agent --continue

# Short form
echo "Continue where we left off" | agent -c

# Resume a specific session by ID (creates a fork with new UUID by default)
echo "Let's continue" | agent --resume ses_abc123xyz

# Continue in the same session without forking
echo "Keep going" | agent --continue --no-fork

# Resume specific session without forking
echo "Keep going" | agent --resume ses_abc123xyz --no-fork
```

**Note**: By default, `--resume` and `--continue` create a new session ID (fork) to preserve the original conversation history. Use `--no-fork` to continue in the same session.

### File-linked conversation history

Use `--conversation-history-as-a-file-link` to keep a full local transcript while sending a smaller window to the model. The first system message contains a stable file URL and a local path, including when you supply your own instructions. The agent can recover earlier messages with its file tools. Choose a model and tool preset with local read access. A remote model cannot open the URL on its own.

```bash
# Keep the newest messages that fit half the model context, with a floor of two.
agent --conversation-history-as-a-file-link \
  --conversation-history-context-percent 50 --conversation-history-min-messages 2 \
  -p "Review the tests and remember which ones cover caching."

# Continue in the same session and grow a new prefix after each reset.
agent --continue --no-fork --conversation-history-as-a-file-link \
  --conversation-history-mode reset --conversation-history-format lino \
  --conversation-history-standard pi -p "Check the caching tests again."
```

- **Continuous** keeps the newest contiguous messages that fit. Set `--conversation-history-min-messages` to retain more even if they exceed the target. The default is one. A stored assistant message includes its tool calls and results together.
- **Reset** clears prior history back to the link at the threshold and appends the input needing a reply. Until the next reset, the prefix can be reused by a provider with prompt caching. A tool step keeps the call and result together. The minimum applies only to continuous mode.
- Both modes target 75% of model context by default. The estimate includes system instructions and tools. Leave space for output and tokenizer differences. Unknown or unlimited context has no percentage cutoff. Use `--conversation-history-max-messages` to cap the count in either mode. A provider can still reject an oversized request.
- Choose `json` for an array, `jsonl` for one JSON record per line (default), or `lino` for one Links Notation record per line. The default `unified-opencode` (also `unified`) keeps complete Agent messages with their parts. Select `opencode`, `codex` or `pi` for native message shapes. `unified-codex` and `unified-pi` also carry the original record in `agent`. These are transcript projections for reading. Resume through Agent's session ID. History settings are independent of stdin and stdout.

The file lives under `$XDG_DATA_HOME/link-assistant-agent/history/<sessionID>.<standard>.<format>` (normally under `~/.local/share` on Linux). Agent refreshes it before model calls and after the final reply. Changing encoding or standard creates a separate snapshot. Resuming a fork gives it its own file. Session deletion removes its snapshots.

**Privacy** — The file can include sensitive prompts, reasoning, attachments and tool output. Agent writes it with private permissions on POSIX. The provider sees the local path and any data the agent reads back. Avoid sharing the file or reading the entire transcript into a small context.

File-linked history skips per-turn AI summaries and tool-output pruning. It cannot recover data already removed from storage. It also skips automatic compaction unless you enable it explicitly.

### Compaction checkpoints

File links, compaction before rolling, checkpoint indexes and the experimental running summary are all opt-in. Use any combination of these four switches. Repeat the ones you want when you resume.

| Switch                                  | Default                                                               | Effect                                                                                                                                                                                                                                                    |
| --------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--conversation-history-as-a-file-link` | Off                                                                   | Link the entire transcript and bound the working window.                                                                                                                                                                                                  |
| `--auto-compaction`                     | Off with a file link, on otherwise unless disabled by the environment | Summarize on context pressure or provider overflow. With a link, also summarize before continuous or reset rolling would drop messages. Use `--no-auto-compaction` to turn it off. An explicit flag overrides `LINK_ASSISTANT_AGENT_DISABLE_AUTOCOMPACT`. |
| `--save-compaction-checkpoints`         | Off                                                                   | Mark successful compaction summaries in the conversation and link a private index for reading individual checkpoints.                                                                                                                                     |
| `--conversation-summary`                | Off                                                                   | **Experimental.** After each successful compaction, ask the compaction model to combine the new checkpoint with the previous overview. Include the updated overview as historical context on subsequent requests.                                         |

```bash
# Combine all four. Set a small message cap to exercise the first checkpoint.
printf 'Remember the word elm.\nWhat was the word?\n' | agent \
  --no-auto-merge-queued-messages --conversation-history-as-a-file-link \
  --conversation-history-max-messages 1 --auto-compaction \
  --save-compaction-checkpoints --conversation-summary

# Read an older checkpoint without generating another or linking the transcript.
agent --continue --no-fork --no-auto-compaction --save-compaction-checkpoints \
  -p "Read checkpoint 1 and list the original goals."
```

The latest compaction summary stays in working context alongside the link. Its tokens count against the budget, outside the recent message cap. If a new request triggers rolling, Agent keeps that request intact after the summary. A provider can still reject a summary or request that exceeds its context.

Normal compaction already stores its working summary. Saving checkpoints adds `info.checkpoint` to each new successful summary and exposes `history/<sessionID>.checkpoints.jsonl` in the same private directory as transcripts. Each line contains a one-based number, message ID, creation time and summary. For checkpoint 3, use the read tool with `offset=2` and `limit=1`. For long lines, use `columnOffset`. The index works with all transcript formats and also with the transcript disabled. Forks have their own paths and message IDs.

The overview costs one extra model request per completed checkpoint. It is stored as `info.conversationSummary` on that summary. If the update fails, Agent keeps the previous overview. No new model calls for the overview occur on ordinary turns, resume, fork, or failed compactions. The two opt-ins can reuse saved data when auto-compaction is off. Neither enables compaction on its own. Per-turn `--summarize-session` metadata is separate. Treat both summaries and the checkpoint file as sensitive conversation data.

## CLI Options

```bash
agent [options]

Options:
  --model                        Model to use in format providerID/modelID
                                 Default: kilo/nemotron-3.5-super-vl-free
  --protocol                     opencode, codex, pi, unified, unified-opencode, unified-codex or unified-pi
  --wire-format                  json or lino for both stdin and output
  --conversation-history-as-a-file-link   Enable file-linked history (default off)
  --auto-compaction                       Compact before rolling or on overflow
  --save-compaction-checkpoints           Save and link a checkpoint index
  --conversation-summary                  Refresh the overview at each checkpoint (experimental)
  --conversation-history-mode             continuous (default) or reset
  --conversation-history-context-percent  Input target above 0 and up to 100 (default 75)
  --conversation-history-min-messages     Positive continuous minimum (default 1)
  --conversation-history-max-messages     Optional integer cap at least as large as the minimum
  --conversation-history-format           json, jsonl (default) or lino
  --conversation-history-standard         Same choices as --protocol (default unified-opencode)
  --tool-preset                  current (default), opencode, codex or pi
  --prompt-preset                current, minimal or empty
  --json-standard                Legacy opencode (default), claude, codex, pi or unified presets
  --json-schema                  Require a final answer matching a JSON Schema file or inline JSON
  --lino-schema                  Require a final answer matching a Links Notation schema file or inline value
  --output-format, --format      Event format
                                 Choices: "json" (OpenCode), "lino" (Links Notation), "stream-json" (Claude NDJSON)
  --input-format                 Input format
                                 Choices: "text" (default), "stream-json" (JSONL), "lino"
  --use-existing-claude-oauth    Use existing Claude OAuth credentials
                                 from ~/.claude/.credentials.json
  --system-message               Full override of the system message
  --system-message-file          Full override of the system message from file
  --append-system-message        Append to the default system message
  --append-system-message-file   Append to the default system message from file
  --reasoning-effort <level>     Set reasoning effort to low, medium, or high
  --max-output-tokens <n>        Cap output tokens per model request

Permission Options:
  --read-only                    Enforceable read-only / planning mode.
                                 Disables all filesystem-mutating and shell
                                 tools (bash, edit, write, multiedit, patch)
                                 so the agent can only read, search and plan.
                                 Env: LINK_ASSISTANT_AGENT_READ_ONLY=true
  --disable-tools <list>         Comma-separated list of tool ids to disable
                                 (e.g. "bash,write,edit"). Disabled tools are
                                 never exposed to the model and are rejected if
                                 invoked via batch.
                                 Env: LINK_ASSISTANT_AGENT_DISABLE_TOOLS

Compatibility Options (issue #335):
  Each option restores behaviour from before the OpenCode stability sync, or
  tunes a new limit. Every option also has a LINK_ASSISTANT_AGENT_* env var.
  --bash-shell <auto|legacy|path> Shell for the bash tool. "auto" (default):
                                 $SHELL if POSIX, else bash, else /bin/sh;
                                 "legacy": /bin/sh as before.
                                 Env: LINK_ASSISTANT_AGENT_BASH_SHELL
  --legacy-tool-output           Empty edit/write output, head-truncated bash
                                 output, empty read past EOF (as before).
                                 Env: LINK_ASSISTANT_AGENT_LEGACY_TOOL_OUTPUT
  --legacy-edit-matching         Loose fuzzy edit matching; an empty oldString
                                 overwrites an existing file (as before).
                                 Env: LINK_ASSISTANT_AGENT_LEGACY_EDIT_MATCHING
  --glob-follow-symlinks         Follow symlinked directories in glob/ls.
                                 Env: LINK_ASSISTANT_AGENT_GLOB_FOLLOW_SYMLINKS
  --no-grep-hidden               Do not search hidden files in grep.
                                 Env: LINK_ASSISTANT_AGENT_GREP_HIDDEN=false
  --grep-timeout-ms <ms>         Timeout of one grep search (default 30000,
                                 0 = none). Env: LINK_ASSISTANT_AGENT_GREP_TIMEOUT_MS
  --read-max-lines <n>           Max lines per read call (default 2000,
                                 0 = no cap). Env: LINK_ASSISTANT_AGENT_READ_MAX_LINES
  --read-max-bytes <n>           Max bytes per read call (default 51200,
                                 0 = no cap). Env: LINK_ASSISTANT_AGENT_READ_MAX_BYTES
  --legacy-error-names           Report ContextOverflowError as a
                                 non-retryable APIError in JSON output.
                                 Env: LINK_ASSISTANT_AGENT_LEGACY_ERROR_NAMES
  --legacy-token-usage           tokens.output includes reasoning tokens.
                                 Env: LINK_ASSISTANT_AGENT_LEGACY_TOKEN_USAGE
  --legacy-loop-exit             End the turn on a "stop" finish even when
                                 tools ran in that step.
                                 Env: LINK_ASSISTANT_AGENT_LEGACY_LOOP_EXIT
  --mcp-connect-timeout <ms>     Default MCP connect/initialize timeout
                                 (default 30000, 0 = none). Per server:
                                 "connect_timeout" in the mcp config.
                                 Env: LINK_ASSISTANT_AGENT_MCP_CONNECT_TIMEOUT

Stdin Mode Options:
  -p, --prompt                   Direct prompt (bypasses stdin reading)
  --disable-stdin                Disable stdin streaming (requires --prompt)
  --stdin-stream-timeout         Timeout in ms for stdin reading (default: none)
  --interactive                  Accept plain text input (default: true)
  --no-interactive               Only accept JSON input
  --auto-merge-queued-messages   Merge rapidly arriving lines (default: true)
  --no-auto-merge-queued-messages Treat each line as separate message
  --always-accept-stdin          Keep accepting input after agent finishes (default: true)
  --no-always-accept-stdin       Single-message mode - exit after first response
  --compact-json                 Output compact JSON for program-to-program use

Session Resume Options:
  -r, --resume <sessionID>       Resume a specific session by ID
                                 By default, forks with a new UUID
  -c, --continue                 Continue the most recent session
                                 By default, forks with a new UUID
  --no-fork                      When used with --resume or --continue,
                                 continue in the same session without forking

  --help                         Show help
  --version                      Show version number

Commands:
  auth login           Authenticate with a provider (Anthropic, GitHub Copilot, etc.)
  auth logout          Remove credentials for a provider
  auth list            List configured credentials
  auth status          Check authentication status (experimental)
  mcp                  MCP server commands
```

See [docs/stdin-mode.md](../docs/stdin-mode.md) for comprehensive stdin mode documentation.

### Completion options

```bash
agent --reasoning-effort low --max-output-tokens 512 --prompt "Summarize this project"
```

`--reasoning-effort` selects `low`, `medium`, or `high` for the models used during the run. Agent translates the setting into the selected provider's reasoning controls. For custom provider models, set `reasoning: true` in the model configuration if the model supports reasoning.

`--max-output-tokens` takes a positive integer. The limit applies to each model request, including requests after tool calls. The model's output limit and available context may reduce it further.

The JSON stream emits a `warning` with `option`, `requested`, `providerID`, and `modelID` when Agent detects that a setting was ignored or the provider required an adjustment. The `code` is `completion_option_ignored` or `completion_option_adjusted`. These warnings allow the run to continue. Provider support and usage reporting determine which deviations Agent can detect.

Hosts that embed the CLI supply configuration through `LINK_ASSISTANT_AGENT_CONFIG_DIR`, `LINK_ASSISTANT_AGENT_CONFIG` or `LINK_ASSISTANT_AGENT_CONFIG_CONTENT` — never by relocating `XDG_CONFIG_HOME`, which would also hide `gh`/`git` credentials from the agent's tool calls. See [docs/host-integration.md](../docs/host-integration.md).

### JSON Output Standards

See [headless protocols](../docs/headless-protocols.md) for OpenCode, Codex and Pi tool presets, minimal system prompts and unified bidirectional JSON or Links Notation streams. The two original `--json-standard` modes remain available below.

#### OpenCode Standard (default)

The OpenCode format is the default JSON output format, compatible with `opencode run --format json`:

```bash
echo "hi" | agent --json-standard opencode
```

- **Format**: Pretty-printed JSON (human-readable with indentation)
- **Event Types**: `step_start`, `step_finish`, `reasoning`, `text`, `tool_use`, `error`
  (`error` only for failures that end the turn or session; a failed tool call
  is reported on its `tool_use` event — see
  [Error Events](../docs/stdin-mode.md#error-events))
- **Timestamps**: Unix milliseconds (number)
- **Session ID**: `sessionID` (camelCase)

#### Reasoning and Links Notation

When a provider returns reasoning text, the CLI emits a `reasoning` event
when each part finishes. Read `part.text` for that part and use `text` events
for the answer. The event includes `timestamp`, `sessionID` and the complete
part with its IDs, timing and any provider metadata. A token count alone
does not produce a reasoning event.

```bash
agent run --format json "Check this calculation"
agent run --format lino "Check this calculation"
echo "Check this calculation" | agent --output-format lino
```

The explicit `run --format json` command writes one JSON event per line.
Links Notation carries the same OpenCode records, including logs, input,
steps and tool calls. Decode each line with `decodeLine({ notation: line })`
from `lino-objects-codec` to recover the event, including multiline text.
The `--lino-schema` option independently controls the final answer schema.

#### Claude Standard (experimental)

The Claude format provides compatibility with Anthropic's Claude CLI `--output-format stream-json`:

```bash
echo "hi" | agent --json-standard claude
```

- **Format**: NDJSON (Newline-Delimited JSON - compact, one JSON per line)
- **Event Types**: `init`, `message`, `tool_use`, `tool_result`, `result`
- **Timestamps**: ISO 8601 strings
- **Session ID**: `session_id` (snake_case)
- Assistant reasoning uses a `thinking` content block with a `thinking` string. Answer text stays in separate `text` blocks.
- **Model**: the `init` event reports the resolved model as `"model": "<provider>/<model>"`

#### Model Routing Attestation

Both standards emit exactly one `model_resolved` event per run, immediately after
the model is resolved and before the first request reaches a provider:

```json
{
  "type": "model_resolved",
  "timestamp": "2026-08-11T00:12:31.320Z",
  "requested": "formalai/formal-ai",
  "selector": "formalai/formal-ai",
  "providerID": "formalai",
  "modelID": "formal-ai",
  "source": "cli",
  "matchesRequest": true
}
```

Switch on `type` rather than matching the human-readable
`using explicit provider/model` log message — the log message is prose and may be
reworded, the event type is a contract. See
[docs/model-resolved-event.md](../docs/model-resolved-event.md).

### Structured Final Output

In the JavaScript CLI, pass `--json-schema <file|json>` to require a
schema-valid answer for each turn.

```bash
agent --compact-json --prompt 'Return a positive verdict.' \
  --json-schema '{"type":"object","properties":{"verdict":{"type":"string","enum":["yes","no"]}},"required":["verdict"],"additionalProperties":false}'
```

Agent completes any ordinary tool work, then requests the final answer in the
provider's native schema response format or through a required
`structured_output` tool call. For a known compatible gateway, set
`provider.<id>.models.<model>.structured_output` to `true` to enable native
schemas or `false` to select the output tool. For models with no tool calling,
Agent can request the native format immediately.

On success, the JSON stream emits one `structured_output` event per turn before
the idle event. Its `output` field holds the validated JSON value. The event
uses `sessionID` in OpenCode format and `session_id` in Claude format. If the
provider fails to return a complete valid result, Agent emits an error and
returns a nonzero exit status.

Use `--lino-schema <file|lino>` to pass the same schema in the
[`lino-objects-codec` object format](https://github.com/link-foundation/lino-objects-codec).
For example, the following schema requires a boolean `approved` field.

```bash
agent --compact-json --prompt 'Approve the request.' \
  --lino-schema '(
  type "object"
  properties (
    approved (
      type "boolean"
    )
  )
  required (
    "approved"
  )
  additionalProperties false
)'
```

With this option the event also includes a `lino` string containing the result
in Links Notation. This uses the object codec while the
[`lino-schema` API](https://github.com/link-foundation/lino-schema/issues/1) is being developed.

### Input Formats

**Plain Text (auto-converted):**

```bash
echo "your message here" | agent
```

**JSON Format:**

```json
{
  "message": "Your message here",
  "tools": [
    {
      "name": "bash",
      "params": { "command": "ls -la" }
    }
  ]
}
```

**Live `stream-json`:**

For bidirectional drivers, use:

```bash
agent --input-format stream-json --output-format stream-json
```

The live contract supports `user_prompt`, `system`, `interrupt`, and
`permission_response` frames on stdin. It emits replay acknowledgements for
consumed user frames and an explicit idle/turn-boundary event
(`session_idle` in OpenCode output, `idle` in Claude output). See
[docs/stdin-mode.md](../docs/stdin-mode.md#live-stream-json-contract) for the
session resume and steering semantics.

## Supported Tools

All 13 tools are **enabled by default** with **no configuration required**. See [TOOLS.md](../TOOLS.md) for complete documentation.

### File Operations

- **`read`** - Read file contents
- **`write`** - Write files
- **`edit`** - Edit files with string replacement
- **`list`** - List directory contents

### Search Tools

- **`glob`** - File pattern matching (`**/*.js`)
- **`grep`** - Text search with regex support
- **`websearch`** ✨ - Web search via Exa API (no config needed!)
- **`codesearch`** ✨ - Code search via Exa API (no config needed!)

### Execution Tools

- **`bash`** - Execute shell commands
- **`batch`** ✨ - Batch multiple tool calls (no config needed!)
- **`task`** - Launch subagent tasks

### Utility Tools

- **`todo`** - Task tracking
- **`webfetch`** - Fetch and process URLs

✨ = Always enabled (no experimental flags or environment variables needed)

## MCP (Model Context Protocol) Support

The agent supports the Model Context Protocol (MCP), allowing you to extend functionality with MCP servers. MCP enables the agent to interact with external tools and services, such as browser automation via Playwright.

### Installing Playwright MCP

Microsoft's Playwright MCP server provides browser automation capabilities using Playwright. This enables the agent to interact with web pages through structured accessibility snapshots.

**Requirements:**

- Node.js 18 or newer (for running the Playwright MCP server)
- Bun (for running the agent itself)

**Installation:**

```bash
# Add Playwright MCP server to your agent configuration
agent mcp add playwright npx @playwright/mcp@latest

# Verify the configuration
agent mcp list
```

This will create a configuration file at `~/.config/link-assistant-agent/opencode.json` (or your system's config directory) with:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "playwright": {
      "type": "local",
      "command": ["npx", "@playwright/mcp@latest"],
      "enabled": true
    }
  }
}
```

**MCP timeouts:** each server entry accepts `timeout` (ms for listing tools,
default 5000; unchanged meaning) and `connect_timeout` (ms for starting the
server and finishing the `initialize` handshake, default
`--mcp-connect-timeout`, 30000, or `timeout` if larger; `0` disables the
bound). A server that does not connect in time is reported as `failed`
instead of blocking the session.

**Available Playwright Tools:**

Once configured, the agent gains access to 22+ browser automation tools:

- `browser_navigate` - Navigate to a URL
- `browser_click` - Click on an element
- `browser_type` - Type text into an element
- `browser_snapshot` - Capture accessibility snapshot
- `browser_take_screenshot` - Take a screenshot
- `browser_fill_form` - Fill multiple form fields
- `browser_select_option` - Select dropdown option
- `browser_hover` - Hover over element
- `browser_drag` - Drag and drop
- `browser_evaluate` - Execute JavaScript
- `browser_tabs` - Manage browser tabs
- `browser_close` - Close the browser
- `browser_wait_for` - Wait for text/element
- `browser_press_key` - Press keyboard key
- `browser_handle_dialog` - Handle browser dialogs
- `browser_network_requests` - Get network requests
- `browser_console_messages` - Get console messages
- `browser_file_upload` - Upload files
- `browser_resize` - Resize browser window
- `browser_navigate_back` - Navigate back
- `browser_install` - Install browser
- `browser_run_code` - Run Playwright code

**Usage Example:**

```bash
# Tell the agent to navigate to a website and take a screenshot
echo "Navigate to https://example.com and take a screenshot" | agent
```

The agent will automatically use the Playwright MCP tools when browser automation is needed.

**Learn More:**

- [Playwright MCP GitHub Repository](https://github.com/microsoft/playwright-mcp)
- [Using Playwright MCP with Claude Code](https://web.archive.org/web/20261012171652/https://til.simonwillison.net/claude-code/playwright-mcp-claude-code)
- [Playwright MCP Case Study](../docs/case-studies/playwright-mcp-support/case-study.md)

### Managing MCP Servers

**List configured servers:**

```bash
agent mcp list
```

**Add a remote MCP server:**

```bash
agent mcp add myserver --url https://example.com/mcp
```

**Interactive mode:**

If you prefer an interactive setup, just run:

```bash
agent mcp add
```

The interactive prompt will guide you through configuring local or remote MCP servers.

## Key Features

### No Configuration Required

- **WebSearch/CodeSearch**: Work without `LINK_ASSISTANT_AGENT_EXPERIMENTAL_EXA` environment variable
- **Batch Tool**: Always enabled, no experimental flag needed
- **All Tools**: No config files, API keys handled automatically

### OpenCode 100% Compatible

- All tools produce JSON output matching OpenCode's exact format
- WebSearch and CodeSearch tools are verified 100% compatible
- Tool event structure matches OpenCode specifications
- Can be used as drop-in replacement for `opencode run --format json`

### Plain Text Support

Both plain text and JSON input work:

```bash
# Plain text
echo "hello" | bun run src/index.js

# JSON
echo '{"message":"hello"}' | bun run src/index.js
```

Plain text is automatically converted to `{"message":"your text"}` format.

### JSON Event Streaming Output

JSON output is pretty-printed for easy readability while maintaining OpenCode compatibility:

```bash
echo "hi" | agent
```

Output (pretty-printed JSON events):

```json
{
  "type": "step_start",
  "timestamp": 1763618628840,
  "sessionID": "ses_560236487ffe3ROK1ThWvPwTEF",
  "part": {
    "id": "prt_a9fdca4e8001APEs6AriJx67me",
    "type": "step-start",
    ...
  }
}
{
  "type": "text",
  "timestamp": 1763618629886,
  "sessionID": "ses_560236487ffe3ROK1ThWvPwTEF",
  "part": {
    "id": "prt_a9fdca85c001bVEimWb9L3ya6T",
    "type": "text",
    "text": "Hi! How can I help with your coding tasks today?",
    ...
  }
}
{
  "type": "step_finish",
  "timestamp": 1763618629916,
  "sessionID": "ses_560236487ffe3ROK1ThWvPwTEF",
  "part": {
    "id": "prt_a9fdca8ff0015cBrNxckAXI3aE",
    "type": "step-finish",
    "reason": "stop",
    ...
  }
}
```

## Development

### Running in Development Mode

```bash
bun run dev
```

Or run directly:

```bash
bun run src/index.js
```

### Testing

```bash
# Run all tests
npm test

# Run specific test file
bun test ./tests/integration/mcp.js
bun test ./tests/integration/websearch.tools.js
bun test ./tests/integration/batch.tools.js
bun test ./tests/integration/plaintext.input.js
```

For detailed testing information including how to run tests manually and trigger CI tests, see [TESTING.md](../TESTING.md).

### Test Coverage

- ✅ 13 tool implementation tests
- ✅ Plain text input support test
- ✅ OpenCode compatibility tests for websearch/codesearch
- ✅ JSON standard unit tests (opencode and claude formats)
- ✅ All tests pass with 100% OpenCode JSON format compatibility

### Linting and Formatting

```bash
# Run linting
bun run lint

# Fix linting issues
bun run lint:fix

# Format code
bun run format

# Check formatting
bun run format:check
```

### Publishing

The package uses [Changesets](https://github.com/changesets/changesets) for version management:

1. Create a changeset:

   ```bash
   bun run changeset
   ```

2. Version the package:

   ```bash
   bun run changeset:version
   ```

3. Publish to npm:
   ```bash
   bun run changeset:publish
   ```

The package publishes source files directly (no build step required). Bun handles TypeScript execution natively.

## Why Bun-only? No Node.js or Deno support?

This agent is **exclusively built for Bun** for the following reasons:

1. **Faster Development**: No compilation step - direct execution with `bun run`
2. **Simpler Dependencies**: Fewer dev dependencies, no TypeScript compiler overhead
3. **Performance**: Bun's fast runtime and native ESM support
4. **Minimalism**: Single runtime target keeps the codebase simple
5. **Bun Ecosystem**: Leverages Bun-specific features and optimizations

**Not supporting Node.js or Deno is intentional** to keep the project focused and minimal. If you need Node.js/Deno compatibility, consider using [OpenCode](https://github.com/anomalyco/opencode) instead.

## Project Structure

```
js/
├── src/           # Source code
│   ├── index.js   # Main entry point with JSON/plain text input support
│   ├── session/   # Session management and agent implementation
│   └── tool/      # Tool implementations
├── tests/         # Comprehensive test suite
├── experiments/   # Experimental code
├── package.json   # npm package configuration
└── tsconfig.json  # TypeScript configuration
```

## Architecture

This agent-cli reproduces the core architecture of [OpenCode](https://github.com/anomalyco/opencode)'s `run --format json` command:

- **Streaming JSON Events**: Instead of single responses, outputs real-time event stream
- **Event Types**: `tool_use`, `reasoning`, `text`, `step_start`, `step_finish`, `error`
- **Session Management**: Each request gets a unique session ID
- **Tool Execution**: 13 tools with unrestricted access (bash, read, write, edit, list, glob, grep, websearch, codesearch, batch, task, todo, webfetch)
- **Compatible Format**: Events match OpenCode's JSON schema for interoperability

The agent streams events as they occur, providing the same real-time experience as OpenCode's JSON mode.

## Examples

See [EXAMPLES.md](../EXAMPLES.md) for detailed usage examples of each tool with both agent-cli and opencode commands.

## Documentation

For full documentation, see the [main README](../README.md) in the repository root.

- [Models and Pricing](../MODELS.md)
- [Tools Reference](../TOOLS.md)
- [Usage Examples](../EXAMPLES.md)
- [Testing Guide](../TESTING.md)
- [Host Integration](../docs/host-integration.md) — supplying config via `LINK_ASSISTANT_AGENT_CONFIG_DIR`, `LINK_ASSISTANT_AGENT_CONFIG` and `LINK_ASSISTANT_AGENT_CONFIG_CONTENT`

## License

Unlicense (Public Domain)
