# @link-assistant/agent

## 0.34.1

### Patch Changes

- 80b1df2: Handle delayed npm publication and staged version conflicts, verify release metadata, and refresh glob, hono, ignore and minimatch.

## 0.34.0

### Minor Changes

- a188be4: Combine file-linked history with optional auto-compaction, save searchable compaction checkpoints, and opt into an experimental conversation-wide summary refreshed at each checkpoint.

## 0.33.0

### Minor Changes

- a4c2bc7: Add `--conversation-history-as-a-file-link` to keep a complete local transcript and roll the model context continuously or in resets without compaction. Choose JSON, JSONL or Links Notation and OpenCode, Codex, Pi or unified records.

## 0.32.2

### Patch Changes

- a128330: Update the shared release scripts to verify crates.io trusted publishing and handle authentication fallback safely.

## 0.32.1

### Patch Changes

- 26fd4e4: Refresh dependencies, remove unused OpenTUI peers that prevented upgrading the Bash parser, use secure random IDs, and recover CI jobs that could not acquire a hosted runner.

## 0.32.0

### Minor Changes

- dcab0a0: Add headless OpenCode, Codex and Pi tool and protocol presets, unified JSON and Links Notation streams, and minimal prompt options. Release consumed input and bound response buffering.

  Switch the withdrawn Kilo free Ultra default to Nemotron 3.5 Super VL. Existing short and provider-qualified aliases warn and resolve to the available free model.

## 0.31.0

### Minor Changes

- 6a165e1: Emit completed provider reasoning separately from answer text in JSON and Claude streams. Use `--format lino` or `--output-format lino` for one Links Notation record per event.

## 0.30.0

### Minor Changes

- 8569376: Publish the built-in tool catalogue and shared CLI options in Links Notation. Store sessions, messages, and parts as duplet links, with structure-addressed message and part IDs and support for cross-session references.

### Patch Changes

- 862b0d0: Replay buffered provider POST requests after socket errors, rate limits and transient server errors. Preserve the original failure for one-shot uploads.

## 0.29.0

### Minor Changes

- 8cc155b: Add per-run `--reasoning-effort` and `--max-output-tokens` flags for model requests. Report ignored or adjusted settings as non-fatal JSON warnings.

## 0.28.0

### Minor Changes

- 545c4ce: Add validated final output with `--json-schema` or `--lino-schema`. Use the model's native schema response format when available, or require a final `structured_output` tool call. Emit the validated result as a `structured_output` event.

## 0.27.4

### Patch Changes

- 3390c7a: Allow session message requests to complete when provider work keeps the HTTP response idle for more than 255 seconds.

## 0.27.3

### Patch Changes

- 39c869c: Let OpenAI-compatible gateways opt in to the native Agent session ID on conversation turns with `provider.<id>.options.sendSessionId`. The `x-opencode-session-id` header stays stable across turns and when resuming the same session.

## 0.27.2

### Patch Changes

- 7795b58: Make CI validate frozen dependencies and merge results, restore dependency freshness,
  remove deprecated transitive dependencies, and enforce release and workflow quality guards.

## 0.27.1

### Patch Changes

- 0fe9bff: fix: sync reliability fixes for existing tools, the session loop, providers and MCP from upstream OpenCode (#335)

  - `edit` and `write` serialize changes to the same file, so parallel edits no
    longer overwrite each other (upstream #4388, #23483).
  - `edit` no longer replaces unrelated code through loose fuzzy matching, and
    an empty `oldString` no longer overwrites an existing file (upstream #30932).
  - `edit` keeps CRLF, mixed line endings and a UTF-8 BOM; `write` keeps the
    BOM (upstream #9443, #53166, #23797).
  - `replaceAll` inserts `$&`, `$1` and similar text literally.
  - The "modified since read" check compares file mtime and size instead of
    clocks, and treats equivalent paths as one file (upstream #17835, #20367).
  - `edit` works right after `write`, and both return a short confirmation.
  - `read` resolves relative paths against the session directory, caps output
    at 50 KB and 2000 lines, handles CRLF files, directories and file names
    with macOS narrow no-break spaces or curly quotes, and samples only 4 KB
    for the binary check.
  - `grep` keeps matches when some paths are unreadable (rg exit 2), searches
    hidden files except `.git`, honours aborts, times out after 30 s, and
    reports invalid regexes and missing paths clearly.
  - `glob` and `ls` no longer hang after their 100-result limit, stop rg on
    abort, do not follow symlinked directories, and ignore a user ripgrep
    config.
  - `bash` runs commands in `$SHELL` or bash instead of `/bin/sh`, keeps the
    end of long output (where errors are), never splits UTF-8 characters,
    bounds the live metadata preview, frees parser trees, and asks for
    permission for write redirects in read-only/plan modes.
  - `webfetch`, `websearch` and `codesearch` enforce the 5 MB limit while
    streaming, time out with a clear message, retry Cloudflare challenges with
    an honest user agent, accept plain JSON or SSE replies from Exa, and pass
    `EXA_API_KEY` when set; `webfetch` defaults to markdown.
  - Tools no longer stack a new execute wrapper on every init, and `task`
    always unsubscribes from child-session events.
  - A prompt that exceeds the context window (400 "prompt is too long", 413,
    mid-stream `context_length_exceeded`) compacts the session and carries on
    instead of ending it; a second overflow stops with a clear error
    (upstream #6480, #14707).
  - Tool calls reported with finish reason `stop` still get their results sent
    back to the model (upstream #14973).
  - Retryable 5xx stream errors, plain-text rate limits, Vertex
    `RESOURCE_EXHAUSTED`, OpenAI item 404s and truncated gzip bodies are
    retried; retry delays never exceed the `setTimeout` limit; API errors
    include the body's message.
  - A `retry-after` longer than the retry timeout now stops the turn instead of
    starting another step, and retry-only errors can be saved on a message.
  - Interrupted tools keep their start time and partial output and are marked
    `interrupted`; non-object tool input is stored as `{ value }`; tool events
    that arrive without `tool-input-start` are kept.
  - Lone UTF-16 surrogates, empty Anthropic/Bedrock parts and empty user
    messages are no longer sent; provider signatures and reasoning from another
    model are not replayed; prompt caching merges provider options deeply and
    uses Bedrock's cache-point format; Moonshot/Kimi tool schemas are fixed.
  - Reasoning tokens are no longer charged twice, and the Anthropic thinking
    budget is kept within the model's output limit.
  - MCP: connect and `tools/list` time out, list pagination is bounded,
    servers are listed in parallel, failed clients are closed and reported as
    `failed` (also for invalid URLs), servers without tools stay connected,
    results without `content` are normalized, a timed-out call is really
    aborted, per-tool timeouts work for server names with `_`, the connect
    timeout is no longer `NaN`, and dispose stops grandchild processes.
  - `cancel()` rejects queued callers with an `AbortError`.
  - Memory: the SSE usage map is bounded, the usage tee branch is always read to
    the end, retried 5xx/429 bodies are cancelled, retry sleeps and grep/bash
    drop their abort listeners, `withTimeout` clears its timer on rejection,
    disposed instances leave the cache, cancelled turns reject their pending
    permission asks, and deleting a session drops its file read stamps.
  - Continuous and single-shot modes no longer wait forever for `session.idle`
    when a prompt fails before its loop starts.
  - MCP servers accept `connect_timeout`; `timeout` keeps its previous meaning
    (listing tools). Credentials in MCP and provider URLs are masked in verbose
    logs.
  - The default model and default compaction model are now
    `kilo/nemotron-3-ultra-free` (1M context), and the default compaction
    cascade is `(kilo/nemotron-3-ultra-free kilo/nemotron-3.5-lightning-free same)`,
    because Kilo withdrew Nemotron 3 Super. `kilo/nemotron-3-super-free` (and the
    bare `nemotron-3-super-free`) stays accepted as a deprecated alias that runs
    on `kilo/nemotron-3-ultra-free` and logs one warning naming the
    replacement. The free-model drift check skips deprecated aliases and
    requires every alias target to be a built-in model.
  - Git worktrees and submodules no longer crash the CLI: the project id cache
    was written to `.git/opencode` while `.git` is a file there, and the
    unhandled ENOTDIR rejection ended the process. The id is now cached in the
    common git directory (as upstream does), and a failed cache write is only
    logged.
  - npm dependencies are refreshed to their latest releases (the `ai` SDK and
    every `@ai-sdk/*` provider, `@agentclientprotocol/sdk`,
    `@modelcontextprotocol/sdk`, `@opencode-ai/sdk`, `@opentui/*` 0.8,
    `command-stream`, `hono`, `remeda`, `google-auth-library`, `glob` 14,
    `minimatch` 11 and the rest). `solid-js` is no longer pinned and the
    obsolete `seroval` override is dropped. `lino-arguments` stays on 0.3.x:
    0.4.0 throws "Ambiguous environment aliases" at startup when both spellings
    of a variable are set (for example `http_proxy` and `HTTP_PROXY`).

  Backward compatibility: every user-visible change can be reverted with an
  option (each also has a `LINK_ASSISTANT_AGENT_*` env var): `--bash-shell legacy`,
  `--legacy-tool-output`, `--legacy-edit-matching`, `--glob-follow-symlinks`,
  `--no-grep-hidden`, `--grep-timeout-ms 0`, `--read-max-lines 0`,
  `--read-max-bytes 0`, `--legacy-error-names`, `--legacy-token-usage`,
  `--legacy-loop-exit` and `--mcp-connect-timeout 0`.

## 0.27.0

### Minor Changes

- c0187d1: feat: support every AI provider OpenCode supports, plus gpt4free, with live model discovery (#334)

  - Every [models.dev](https://models.dev) provider loads, including those
    whose base URLs use `${ENV}` templates (Cloudflare, Databricks, Snowflake
    Cortex, Vertex, Neon and others) and per-model endpoints. Ported OpenCode's
    custom loaders for Amazon Bedrock (including Mantle), Google Vertex,
    Cloudflare AI Gateway and Workers AI, Snowflake Cortex and SAP AI Core.
    Venice and AIHubMix fall back to their OpenAI-compatible endpoints.
  - Ported OpenCode's subscription logins to `agent auth login`: xAI
    (SuperGrok), Poe, DigitalOcean, GitLab (gitlab.com and self-managed) and
    Azure Microsoft Entra ID through the Azure CLI. They join the existing
    Claude, ChatGPT, GitHub Copilot, Google, Qwen and Kilo logins.
  - Sends `prompt_cache_key` to the openai-compatible providers OpenCode
    enables it for.
  - New providers that models.dev does not list: `gpt4free` (local
    Interference API, `G4F_PROVIDER` pinning), `g4f-space`, `pollinations`,
    `airforce`, `aibadgr`, `api-route`, `cheaperinference`, `theb`, `ollama`,
    `vllm`, `llamacpp` and `omniroute`. Keyless ones are used only when named
    with `--model`.
  - Live model discovery: each provider's own token-free listing endpoint
    (including Azure deployments) adds models released since the last
    models.dev update. The listing is cached for at least an hour, and
    endpoints that spend tokens are refused. Set
    `LINK_ASSISTANT_AGENT_MODEL_DISCOVERY=off` to turn it off.
  - `agent models` gains `--discover`, `--refresh` and `--free`.
  - New docs: `docs/providers.md`, with a generated table of all models.dev
    providers (`bun scripts/generate-provider-docs.mjs`),
    `docs/gpt4free.md` and `docs/model-discovery.md`. Refreshed `MODELS.md`
    and `FREE_MODELS.md` with current models.
  - Updated the AI SDK provider packages, `ai`, `google-auth-library` and the
    other direct dependencies to their latest releases.

### Patch Changes

- 3296fd4: fix(ci): remove CI/CD false positives and false negatives (#337)

  - The step budget wrapper (`scripts/run-with-budget-warning.sh`) no longer
    kills a command up to a second before its budget ends: bash's `SECONDS`
    counts second boundaries, so a 3s budget could expire after about 2s. This
    failed the JS unit tests on macOS and blocked the release of #334.
  - The changeset check counts only the changesets a pull request adds, so an
    unreleased changeset from an earlier pull request no longer satisfies it.
  - `agent generate` builds the agent configuration with `generateText` and
    `Output.object` instead of the deprecated `generateObject`, so it no longer
    prints an AI SDK `DeprecationWarning`. The AI SDK warning tests now capture
    warnings through `AI_SDK_LOG_WARNINGS`: AI SDK 7 reports them through
    `process.emitWarning`, which the old `console.warn` mock never saw.
  - The `allowScripts` entry for `node-pty` matches the locked 1.1.0 instead of
    1.2.0-beta.15, and `js/.npmrc` sets `strict-allow-scripts` so a stale entry
    fails the install instead of logging a warning. CI installs on Node 26,
    which `@opentui/core` requires.
  - Instant Release runs only after lint, the tests, the verbose integration
    test and the package install check pass, and every release job requires
    lint and test to succeed.
  - A release rerun recognises that an earlier attempt already pushed its
    version commit when main moved meanwhile, instead of skipping the publish.
  - The release pushes its version commit with up to three attempts, rebasing
    onto main when another merge landed first, instead of failing the release.
  - The pipeline status gate fails on every unsuccessful job result, including
    a test that `timeout-minutes` cancelled on a pull request. A cancellation
    passes only when a newer run replaced this one and the job's own
    `cancel-in-progress` allowed that. Set `PIPELINE_STATUS_VERBOSE=1` to trace
    each decision. Every workflow now ends in such a gate.
  - Model tests fail at once with the secret's name when `GROQ_API_KEY` is
    missing, and warn when Kilo models run without `KILO_API_KEY`.
  - Refresh the AI SDK packages to their latest patch releases, which the
    Dependency Freshness check requires, and update `ip-address` to 10.7.4 for
    GHSA-rxp7-6hxx-x8q5.

## 0.26.15

### Patch Changes

- 4adadf4: fix: a failed tool call is no longer emitted as a fatal top-level `error` event

  A tool call that fails (a missing file, a bad edit anchor, a non-zero `bash`
  exit) is a normal tool result that the model recovers from, but the CLI also
  emitted it as a top-level `{"type":"error"}` event, the type reserved for
  failures that end the turn or session. Consumers such as Hive Mind treat that
  event as fatal, so one recoverable tool error failed the whole run.

  A failed tool call is now reported only on its own event: `tool_use` with
  `part.state.status: "error"` in OpenCode output, and a `tool_result` with
  `status: "error"` on stdout in Claude `stream-json` output. `error` events are
  emitted only for session- or turn-ending failures. The contract is documented
  in `docs/stdin-mode.md` (#332).

## 0.26.14

### Patch Changes

- 4adadf4: fix: a failed tool call is no longer emitted as a fatal top-level `error` event

  A tool call that fails (a missing file, a bad edit anchor, a non-zero `bash`
  exit) is a normal tool result that the model recovers from, but the CLI also
  emitted it as a top-level `{"type":"error"}` event, the type reserved for
  failures that end the turn or session. Consumers such as Hive Mind treat that
  event as fatal, so one recoverable tool error failed the whole run.

  A failed tool call is now reported only on its own event: `tool_use` with
  `part.state.status: "error"` in OpenCode output, and a `tool_result` with
  `status: "error"` on stdout in Claude `stream-json` output. `error` events are
  emitted only for session- or turn-ending failures. The contract is documented
  in `docs/stdin-mode.md` (#332).

## 0.26.13

### Patch Changes

- f371a24: Replace withdrawn free model defaults with Kilo Nemotron 3 Super, refresh Kilo and Zen built-ins, stop retrying Zen FreeTierError responses, and check both provider catalogs daily for model drift.

  Override the pinned Solid runtime's Seroval dependency with patched 1.6.9 to resolve critical deserialization advisories. Refresh direct dependencies, including current OpenTUI, AI SDK, and command-stream releases. Keep Solid and web-tree-sitter pinned to the versions required by OpenTUI, linking the active upstream parser compatibility issue.

  Run bash tool commands through command-stream in the platform shell, with one AbortSignal for timeout and caller abort, process-tree cancellation (stopping the Windows process tree with taskkill until command-stream does), and live output streaming.

  Validate the shipped default model, single compaction model, and expanded cascade against live provider catalogs or non-deprecated models.dev metadata in CI and daily, with JavaScript/Rust parity coverage.

## 0.26.12

### Patch Changes

- f371a24: Replace withdrawn free model defaults with Kilo Nemotron 3 Super, refresh Kilo and Zen built-ins, stop retrying Zen FreeTierError responses, and check both provider catalogs daily for model drift.

  Override the pinned Solid runtime's Seroval dependency with patched 1.6.9 to resolve critical deserialization advisories. Refresh direct dependencies, including current OpenTUI, AI SDK, and command-stream releases. Keep Solid and web-tree-sitter pinned to the versions required by OpenTUI, linking the active upstream parser compatibility issue.

  Run bash tool commands through command-stream in the platform shell, with one AbortSignal for timeout and caller abort, process-tree cancellation (stopping the Windows process tree with taskkill until command-stream does), and live output streaming.

## 0.26.11

### Patch Changes

- bf31ae3: Run bash tool commands through command-stream in the platform shell, with one AbortSignal for timeout and caller abort, process-tree cancellation (stopping the Windows process tree with taskkill until command-stream does), and live output streaming.

## 0.26.10

### Patch Changes

- f551516: Update JavaScript dependencies to current releases and migrate the local providers to AI SDK 7's Language Model V4 interface. Keep the two OpenTUI peer dependencies pinned to compatible versions until upstream supports their latest releases.

  Allow npm registry propagation for five minutes and complete interrupted GitHub release steps for a version already published to npm.

  Expose failed process exit codes in model-visible tool output and propagate tool errors through AI SDK provider requests, session history, batch calls, and stream-json. Preserve command metadata and fix completion of commands cancelled before execution begins.

  Prepare the bash parser for web-tree-sitter's renamed WASM export and verify permission enforcement with 0.25.10 and 0.27.0 in packed-package tests. Keep the 0.25.10 dependency pin until OpenTUI supports the current runtime (Agent #322).

  Refresh OpenTUI to 0.5.13 and the other newly released direct patches, including both lockfiles' patched brace-expansion and ip-address resolutions.

## 0.26.9

### Patch Changes

- f551516: Update JavaScript dependencies to current releases and migrate the local providers to AI SDK 7's Language Model V4 interface. Keep the two OpenTUI peer dependencies pinned to compatible versions until upstream supports their latest releases.

  Allow npm registry propagation for five minutes and complete interrupted GitHub release steps for a version already published to npm.

  Prepare the bash parser for web-tree-sitter's renamed WASM export and verify permission enforcement with 0.25.10 and 0.27.0 in packed-package tests. Keep the 0.25.10 dependency pin until OpenTUI supports the current runtime (Agent #322).

  Refresh OpenTUI to 0.5.13 and the other newly released direct patches, including both lockfiles' patched brace-expansion and ip-address resolutions.

## 0.26.8

### Patch Changes

- f551516: Update JavaScript dependencies to current releases and migrate the local providers to AI SDK 7's Language Model V4 interface. Keep the two OpenTUI peer dependencies pinned to compatible versions until upstream supports their latest releases.

  Allow npm registry propagation for five minutes and complete interrupted GitHub release steps for a version already published to npm.

## 0.26.7

### Patch Changes

- f551516: Update JavaScript dependencies to current releases and migrate the local providers to AI SDK 7's Language Model V4 interface. Keep the two OpenTUI peer dependencies pinned to compatible versions until upstream supports their latest releases.

## 0.26.6

### Patch Changes

- 6ed2442: fix: keep other providers out of an explicit `--model` run, and document the host config contract

  With an explicit `--model` on a non-default provider, the built-in compaction
  cascade is resolved against that provider only: models nobody asked for are
  never looked up, logged, or reported as `ProviderModelNotFoundError`, and
  provider registry records (now under the `provider-registry` service) no
  longer carry `providerID`/`modelID` fields for candidates (#313).

  `LINK_ASSISTANT_AGENT_CONFIG_DIR`, `LINK_ASSISTANT_AGENT_CONFIG` and
  `LINK_ASSISTANT_AGENT_CONFIG_CONTENT` are documented as the way a host
  supplies configuration (`docs/host-integration.md`). The CLI warns at startup
  when `XDG_CONFIG_HOME` is relocated without them, since that also hides
  `gh`/`git` credentials from the agent's tool calls (#314).

  Closes #315

## 0.26.5

### Patch Changes

- b08900b: Emit one complete `stream-json` tool-use event and one terminal tool result for each tool call.

## 0.26.4

### Patch Changes

- 8feb57c: fix: accept null Claude OAuth subscription metadata

  Claude Code can store `null` for `subscriptionType` and `rateLimitTier` when
  that optional account metadata is unavailable. Treat those values as omitted
  while continuing to validate the required tokens and expiry, so an unrelated
  provider run does not emit a Claude credential error during discovery.

  Closes #309

## 0.26.3

### Patch Changes

- cfb9811: fix: session summaries and compaction follow `--model`

  The compaction model is used for two secondary calls: context compaction, and the session summary that produces a title and description. Its shipped default names OpenCode models, because the shipped base model is an OpenCode one — so a run started with `--model formalai/formal-ai` still sent every summary request to `opencode/big-pickle` and collected a dozen HTTP 400s (`OpenCode's free tier can only be used in OpenCode`) in an otherwise successful log.

  A compaction default nobody asked for now follows `--model`: when the configured model belongs to another provider, entries from other providers are dropped from the built-in cascade, falling back to the model running the turn. A compaction model named explicitly — on the command line or through `LINK_ASSISTANT_AGENT_DEFAULT_COMPACTION_MODEL(S)` — is still used exactly as written, and a run on the built-in provider keeps the built-in cascade with its rate-limit fallbacks.

  A model can also declare that it has no context window to run out of, as `"limit": { "context": null }` or `"unlimited": true` in its provider config. Compaction, context diagnostics and session summarization are then skipped for it, so an integrator no longer has to pass `--no-summarize-session` on every run. The local diff stat is still recorded, because it costs no API call.

  Closes #307

## 0.26.2

### Patch Changes

- 15e5431: fix: a failed session summary no longer fails the run

  Session summarization is on by default, runs concurrently with the turn and is
  never awaited, so a provider error during it had no rejection handler anywhere:
  it surfaced as `unhandledRejection`, exited the process with status 1 and
  aborted the still-streaming turn, which then emitted no `result` event.

  `SessionSummary.summarize` now cannot reject — its body is guarded and the
  failure is logged as a warning — the title `generateText` call carries the same
  `.catch` the body-summary call already had, and both call sites mark the
  fire-and-forget with `void` and a handler.

  The same defect class is fixed one level up: `src/index.js` ended in a floating
  `main();`, so the whole run lived in a promise nobody awaited. On Linux and
  macOS the pending filesystem I/O of startup keeps Bun's event loop alive; on
  Windows it does not — the loop drained mid-startup and the process exited 0
  after printing its startup logs, without ever contacting the provider or
  emitting a result. Awaiting `main()` keeps the process alive for as long as the
  run takes.

## 0.26.1

### Patch Changes

- cea21b7: fix: share Git objects and prune orphaned snapshot stores

  Snapshot repositories now use the source repository's object database through
  Git alternates instead of duplicating unchanged objects. Old snapshot stores
  whose recorded worktrees no longer exist are removed with their related session
  records, while the newest, recent, and live stores remain protected.

  fix(ci): audit the pipelines for false positives, false negatives and warnings

  The published package no longer depends on `@actions/core`, `@actions/exec`,
  `@actions/github` or the vulnerable `undici` they pulled in, and the release
  scripts survive Node 24's CommonJS namespace shape instead of failing with
  `$ is not a function`. CI additionally lints its own workflows, scans
  dependencies, checks links, fails a run whose jobs were cancelled by a timeout,
  and no longer emits the npm `allow-scripts`, Windows CRLF or AI SDK
  prompt-injection warnings.

## 0.26.0

### Minor Changes

- 4bc4332: feat: emit `model_resolved`, a machine-readable model routing event

  Every run now emits exactly one `model_resolved` event on stdout — on every
  resolution path (`--model provider/model`, `--model <bare id>`, and the default)
  — immediately after the model is resolved and before the first `step_start` and
  the first upstream request. It reports `requested`, `selector`, `providerID`,
  `modelID`, `source` (`cli` | `config` | `default`) and `matchesRequest`, so a
  caller can verify routing without matching the human-readable
  `using explicit provider/model` log message, which is unchanged.

  The Claude stream-json standard now also reports the resolved model on its `init`
  event as `"model": "<providerID>/<modelID>"`.

## 0.25.8

### Patch Changes

- a2df1a5: fix: fail closed when a detected `--model` flag cannot be parsed

  Malformed invocations that place `--model`, its value, and other flags in one
  argv element now emit a structured `ModelResolutionError` and exit non-zero
  before provider resolution or network access. The default model is never used
  as a substitute for an unparseable caller-supplied model.

## 0.25.7

### Patch Changes

- 133dcd2: fix: exit non-zero on fatal startup errors and stop retrying refused connections

  Fixes two failure modes reported in issue #290.

  Fatal startup errors (for example an unknown `provider/model`) previously exited with
  code 0 and emitted no `error` event on the JSON stream — a recurrence of issue #22.
  Model-resolution failures now publish `Session.Event.Error` on the bus, the entry point
  folds in the error state tracked by continuous mode, and the prompt promise is awaited
  after the `session.idle` event so the process can no longer exit before the rejection is
  recorded.

  `ConnectionRefused` and `ENOTFOUND` were classified as retryable, so the default 7 day
  retry budget was spent on endpoints that will never answer. A shared classifier
  (`util/network-error.ts`) now marks permanently unreachable endpoints as non-retryable in
  both the HTTP retry layer and `MessageV2.fromError`. Transient failures such as `EAI_AGAIN`
  and `ECONNRESET` remain retryable.

## 0.25.6

### Patch Changes

- 45a76a2: JSON `error` events now always carry a human-readable `message` string next to
  the machine-readable `error` object (#289). Consumers that interpolated
  `record.error` previously published `[object Object]` and lost the real failure
  cause. The change is additive: the `error` field is unchanged.

## 0.25.5

### Patch Changes

- 79ea855: Fix false positives, false negatives, warnings and errors in CI/CD (#287):
  - Release gating: the verbose HTTP logging integration test no longer asserts a provider-side HTTP 200, so a rate limit (429) or provider outage no longer marks the repository broken and blocks a release.
  - npm publish verification no longer races the registry, and `js/package.json` packaging metadata is corrected.
  - Test-coverage reporting counted only 4 of 52 test files.
  - Lint and format checks now cover the shared `scripts/` helpers, and the pre-commit hook checks the same files CI does.
  - All workflows declare a least-privilege top-level `permissions:` block, a `concurrency:` group, and per-job `timeout-minutes`.
  - Job conditions use `!cancelled()` instead of `always()`, so cancelling a run stops dependent jobs.
  - `workflow_dispatch` inputs and `github.head_ref` are passed through `env:` instead of being interpolated into shell scripts.
  - `bun test` runs with a per-test timeout so a hung test reports before the job timeout.
  - The rate limit wait timer is no longer unref'd, so a retry cannot be dropped while the wait is the only pending work.
  - Third-party actions are pinned to the major versions used by the pipeline templates (`actions/cache@v5`, `peter-evans/create-pull-request@v8`), and a policy test rejects floating refs.

  Adds `js/tests/workflow-policy.js` and `js/tests/verbose-http-log.js` to keep these regressions from returning.

## 0.25.4

### Patch Changes

- 9f57349: Fix three defects that made a session's behaviour unattributable (#285):
  - Unknown model ids no longer silently fall back to the without-todo prompt.
    Prompt selection is now table-driven with an explicit, logged default
    (`anthropic`, which includes the todo/task-tracking discipline). Models that
    genuinely break on todo tools can opt out via `AGENT_SYSTEM_PROMPT`.
  - The product identity (name, repo, issues and docs URLs) lives in one module
    and is substituted into prompts and tool descriptions at render time, so the
    agent no longer tells users it is `opencode` or sends bug reports to
    `sst/opencode`.
  - Session records report the real package version instead of the hard-coded
    `agent-cli-1.0.0`; `--version`, the process log and session records now all
    read the same value.

## 0.25.3

### Patch Changes

- 75dc5da: Eliminate AI SDK warnings from multi-turn OpenAI-compatible runs by passing
  trusted system prompts through the dedicated `system` option and upgrading the
  adapter to its AI SDK 6-compatible Language Model v3 release.

## 0.25.2

### Patch Changes

- b50445f: Pin OpenTUI and Solid to compatible versions so Bun installs no longer emit an incorrect `solid-js` peer dependency warning.

## 0.25.1

### Patch Changes

- ee63864: Report tool names and inputs correctly in `stream-json` tool-use events.

## 0.25.0

### Minor Changes

- 5ad3929: Improve read and grep output for long files and long single-line matches.

## 0.24.3

### Patch Changes

- f01c632: Add built-in Formal AI provider aliases and setup documentation.

## 0.24.2

### Patch Changes

- 0b8bc3b: Fix compaction cascade logging so default fallback model misses no longer emit provider error logs for single-provider configurations.

## 0.24.1

### Patch Changes

- f5c3a3c: Add explicit live stream-json idle events and document resume, replay, and interrupt semantics.

## 0.24.0

### Minor Changes

- 1bd2427: Add a native, enforceable permission system, ported from OpenCode and fully controllable over JSON with no TUI (issue #271).

  **Hard layer.** `--read-only` (env `LINK_ASSISTANT_AGENT_READ_ONLY`) disables every filesystem-mutating and shell tool — `bash`, `edit`, `write`, `multiedit`, `patch` — so the agent can only read, search and plan. The restriction is enforced at tool resolution and also when tools are invoked indirectly via the `batch` tool, so it cannot be bypassed. `--disable-tools bash,write,edit` (env `LINK_ASSISTANT_AGENT_DISABLE_TOOLS`) disables an explicit set of tools. This makes agent-commander's uniform `--read-only` flag enforceable for the `agent` tool, on par with the other supported tools.

  **Fine-grained layer.** `--permission-mode <auto|plan|readonly|ask>` (env `LINK_ASSISTANT_AGENT_PERMISSION_MODE`) plus an OpenCode-compatible `--permission '<json>'` override (env `LINK_ASSISTANT_AGENT_PERMISSION`). The default mode is `auto` (full autonomy, never asks), so existing behavior is unchanged and the full-auto path has zero added overhead.
  - `plan` denies edits, allows read-only shell commands, and asks before anything else.
  - `readonly` denies all mutations (never asks).
  - `ask` requests approval before every mutating tool.
  - `--permission` accepts the OpenCode `{edit, bash, webfetch}` shape (where `bash` is a string or a `{glob: action}` map) and is merged on top of the mode.

  Approvals are exchanged purely as JSON: the agent emits a `permission_request` event on stdout and the consumer replies with a `permission_response` frame (`once` / `always` / `reject`) on stdin, in both text and `stream-json` input modes. See `docs/permissions.md` for the full protocol and `docs/case-studies/issue-271` for the design rationale and prior-art survey. The same policy/mode/override semantics, CLI flags, and JSON schemas are mirrored in the Rust implementation.

## 0.23.0

### Minor Changes

- 3627542: Add Claude-compatible `--input-format stream-json` stdin frames and `--output-format stream-json` alias with user-prompt replay acknowledgements.

## 0.22.10

### Patch Changes

- 1f2f739: Set `opencode/minimax-m2.5-free` as the default model again, update OpenCode Zen free model docs, and add a live Zen free-model fallback for models.dev lag.

## 0.22.9

### Patch Changes

- ca75dcf: Classify provider stream status errors and usage-shape failures as retryable provider errors.

## 0.22.8

### Patch Changes

- 0068041: fix(ci): add recovery for missing Rust GitHub releases and improve crates.io publish resilience

## 0.22.7

### Patch Changes

- 565a76f: Handle crates.io propagation delays and treat "already exists" as successful publish in CI/CD scripts

## 0.22.6

### Patch Changes

- 7cbdfbe: Added shared concurrency group to JS release jobs to prevent race condition with Rust CI/CD pushes to main

## 0.22.5

### Patch Changes

- df1566f: Add CARGO_TOKEN fallback support to publish-to-crates.mjs for organization-level secrets

## 0.22.4

### Patch Changes

- f0c7865: Add publish verification to Rust CI/CD to prevent false positive releases

## 0.22.3

### Patch Changes

- ddf3008: Fix Rust CI/CD publishing by committing Cargo.lock in version bump to prevent cargo publish failure

## 0.22.2

### Patch Changes

- 63b606d: fix: update create-github-release.mjs to support both JS and Rust changelog formats (#247)
  - Fixed changelog version regex to handle Rust's `## [version] - date` format alongside JS's `## version` format
  - Previously the regex would fail to extract release notes for Rust releases due to unescaped `[` brackets and dots

## 0.22.1

### Patch Changes

- df87e66: Lower compaction safety margin from 85% to 75% to reduce context overflow errors. Add token estimation fallback when providers return 0 token counts. Cap maxOutputTokens to never exceed model context limit.

## 0.22.0

### Minor Changes

- 6463a14: feat: add --temperature CLI option for model completion override (#241)
  - Added `--temperature` flag to JS and Rust CLI implementations
  - When set, overrides per-model and per-agent temperature defaults
  - When not set, existing behavior is unchanged
  - Temperature flows through PromptInput schema and User message to AI SDK
  - Priority chain: CLI --temperature > agent config > model defaults

## 0.21.0

### Minor Changes

- c0e8566: feat: replace deprecated qwen3.6-plus-free default with nemotron-3-super-free (#242)
  - Default model changed from `qwen3.6-plus-free` to `nemotron-3-super-free` (~262K context, NVIDIA hybrid Mamba-Transformer)
  - Removed `qwen3.6-plus-free` from compaction models cascade (free promotion ended April 2026)
  - Updated provider priority lists to remove unavailable model
  - Moved `qwen3.6-plus-free` to deprecated/discontinued sections in documentation

## 0.20.2

### Patch Changes

- 4fcc366: fix: resolve Agent CLI problems preventing task completion (#239)
  - `argv.ts`: harden getModelFromProcessArgv() with Bun.argv fallback for global installs (oven-sh/bun#22157)
  - `model-config.js`: add diagnostic logging for model resolution, detect silent Bun/yargs argument parsing mismatch
  - `storage.ts`: sanitize null bytes in migration paths before file operations
  - `prompt.ts`: check for completed tool calls BEFORE zero-token check — prevents premature session termination when provider reports zero tokens but model executed tool calls successfully

## 0.20.1

### Patch Changes

- fix: verbose log messages no longer emitted as "type": "error" events (#235)
  - `provider.ts`: replace `process.stderr.write()` with `log.debug()` for verbose HTTP logging diagnostic breadcrumb — prevents stderr interceptor from wrapping it as `"type": "error"`
  - `verbose-fetch.ts`: exit handler now writes proper JSON `{"type": "log", "level": "warn", ...}` instead of plain text `[verbose]` prefix
  - `index.js`: stderr interceptor now wraps `[verbose]`/`[debug]` prefixed messages as `"type": "log"` instead of `"type": "error"` — a safety net for any remaining plain-text verbose messages
  - Consumers (like Hive Mind's solve.mjs) no longer see false error events from verbose mode

## 0.20.0

### Minor Changes

- 5d34ecd: feat: make qwen3.6-plus-free the default model, add compaction models cascade (#232)
  - Change default model from `minimax-m2.5-free` to `qwen3.6-plus-free` (~1M context)
  - Add `--compaction-models` CLI option for cascading compaction models
  - Default cascade: `(big-pickle nemotron-3-super-free minimax-m2.5-free gpt-5-nano qwen3.6-plus-free same)`
  - Add `nemotron-3-super-free` and `qwen3.6-plus-free` to free models lists
  - Update documentation and provider priority lists

## 0.19.2

### Patch Changes

- 2aeddd6: Fail immediately when explicit model not found in provider, retry server errors (500/502/503), improve logging for HTTP responses, storage migrations, and verbose diagnostics

## 0.19.1

### Patch Changes

- fix: fail immediately when explicit model not found instead of silent fallback (#231)
  - `model-config.js`: throw error instead of warning when explicit `provider/model` specifies a model not found in the provider catalog (previously kimi-k2.5-free was silently routed to minimax-m2.5-free)
  - `provider.ts`: throw `ModelNotFoundError` instead of creating synthetic fallback model info for unknown models after cache refresh
  - `provider.ts`: change stderr verbose diagnostic prefix from `[verbose]` to `[debug]` to avoid outer solver's error detection false positive
  - `retry-fetch.ts`: retry server errors (500, 502, 503) up to 3 times with exponential backoff — prevents lost compaction cycles from intermittent OpenCode API failures
  - `auth/plugins.ts`: add 500 and 502 to retryable HTTP status codes
  - `verbose-fetch.ts`: track pending async stream log operations and warn at process exit if HTTP response bodies were not logged
  - `storage.ts`: log actual error details (name, message, stack) for migration failures instead of swallowing the error
  - Add case study analysis for the issue with timeline reconstruction and root cause analysis

## 0.19.0

### Minor Changes

- effbcfb: feat: centralize agent config with lino-arguments, always log resolved config (#227)
  - Added `lino-arguments` for unified env var resolution (case-insensitive, .lenv support)
  - Created centralized `AgentConfig` module as single source of truth for all configuration
  - All env vars resolved via `getenv()` from lino-arguments (CLI args > env vars > .lenv > defaults)
  - Always log resolved configuration as JSON at startup for debugging
  - Moved all direct `process.env` reads (MCP, read tool) into centralized Flag module
  - `--verbose` is now the most reliable flag: triple-checked via in-memory, AgentConfig, and env var
  - Removed all `OPENCODE_*` env var support; use `LINK_ASSISTANT_AGENT_*` exclusively

## 0.18.3

### Patch Changes

- b3989c2: fix: use compaction model (--compaction-model) for summarization to avoid doubling rate-limit pressure on free-tier main models (#223)

## 0.18.1

### Patch Changes

- e66584f: fix: enable dual HTTP logging (global fetch patch + provider-level wrapper) for complete verbose mode coverage (#221)

## 0.18.0

### Minor Changes

- 74cb3e1: Add --compaction-model (default: opencode/gpt-5-nano) and --compaction-safety-margin (default: 15%) CLI options. When the compaction model has a larger context window than the base model, the safety margin is automatically removed, allowing 100% usage of the base model's usable context. This extends effective working context by ~18% for free tier models at zero cost.

## 0.17.0

### Minor Changes

- 99b34ec: Enable --summarize-session by default and use the same model as --model for session summarization. Add 15% safety margin to compaction overflow detection, context diagnostics to step-finish JSON output, and detailed logging for overflow checks.

## 0.16.18

### Patch Changes

- 7884084: feat: improve verbose HTTP logging reliability (#215)
  - Add diagnostic breadcrumb log ("verbose HTTP logging active") on first HTTP call per provider to confirm the fetch wrapper is in the chain
  - Pass Bun's non-standard `verbose: true` option to fetch() when verbose mode is enabled, enabling detailed connection debugging for socket errors
  - Include stack trace and error.cause in HTTP request failed log entries for better debugging of connection failures
  - Add case study documenting the "socket connection closed unexpectedly" error analysis

## 0.16.17

### Patch Changes

- 9605cfd: fix: prevent agent process leaks with event loop fixes and ESLint rules (#213)
  - Fix setTimeout/setInterval in retry-fetch.ts, session/retry.ts, and util/timeout.ts to use .unref() so timers don't prevent process exit
  - Fix Bun.serve() idleTimeout from 0 (infinite) to 255 (default) to prevent keeping event loop alive
  - Fix setTimeout in continuous-mode.js waitForPending to use .unref()
  - Use process.once('SIGINT') instead of process.on('SIGINT') to prevent handler accumulation
  - Fix missing error listener removal in input-queue.js stop()
  - Add eslint-plugin-promise for detecting dangling/floating promises
  - Add no-restricted-syntax ESLint rules to warn on process.on('SIGINT'/'SIGTERM') — prefer process.once()
  - Remove AGENT_PROCESS_LIFETIME_TIMEOUT (agents can run for hours, global timeout is not appropriate)
  - Add --retry-on-rate-limits flag (use --no-retry-on-rate-limits to disable AI API rate limit retries)
  - Move integration tests to tests/integration/ to prevent bulk running; default bun test runs only unit tests

## 0.16.16

### Patch Changes

- 008aa52: fix: HTTP verbose logging and anthropic provider usage fallback (#211)

  Two fixes for issues observed when running the Agent CLI with `--verbose`
  mode and the `opencode/minimax-m2.5-free` model:
  1. **HTTP request/response logging not appearing in verbose mode**: The
     lazy log callback pattern (`log.info(() => ({...}))`) passed through
     the `log-lazy` npm package, adding indirection that could lose output
     when the CLI runs as a subprocess. Changed all 5 HTTP log call sites
     to use direct calls (`log.info('msg', data)`) since the verbose check
     is already done at the top of the wrapper.
  2. **"Provider returned zero tokens with unknown finish reason" error**:
     When using `@ai-sdk/anthropic` SDK with a custom baseURL (opencode
     proxy), the standard AI SDK usage object is empty but
     `providerMetadata.anthropic.usage` contains valid token data with
     snake_case keys (`input_tokens`, `output_tokens`). Added an anthropic
     metadata fallback in `getUsage()` to extract tokens from this
     metadata, similar to the existing OpenRouter fallback.

## 0.16.14

### Patch Changes

- 1c5ffd1: fix: centralize default model constant and update from kimi-k2.5-free to minimax-m2.5-free (#208)

  The yargs default model in `index.js`, the OAuth fallback check in
  `model-config.js`, and the task tool fallback in `task.ts` referenced
  `opencode/kimi-k2.5-free`, which was discontinued on the OpenCode Zen
  provider. Runs that did not pass `--model` explicitly (or where the
  yargs caching bug #192 caused the CLI argument to be silently dropped)
  would attempt to use the removed model and fail with a 401 ModelError.

  Additionally, the default model was hardcoded in multiple files, making
  future updates error-prone (as demonstrated by this issue).

  Changes:
  - `js/src/cli/defaults.ts`: new file exporting `DEFAULT_MODEL`,
    `DEFAULT_PROVIDER_ID`, and `DEFAULT_MODEL_ID` constants — the single
    source of truth for the default model
  - `js/src/index.js`: import and use `DEFAULT_MODEL` constant for the
    `--model` yargs default
  - `js/src/cli/model-config.js`: import and use `DEFAULT_PROVIDER_ID`
    and `DEFAULT_MODEL_ID` constants in the `--use-existing-claude-oauth`
    check and error messages
  - `js/src/tool/task.ts`: import and use `DEFAULT_PROVIDER_ID` and
    `DEFAULT_MODEL_ID` constants as the fallback model

## 0.16.13

### Patch Changes

- 4377c1d: fix: detect model-not-supported errors from provider response body (#208)

  When the OpenCode provider (and similar OpenRouter-compatible proxies) removes
  or restricts access to a model, the API returns HTTP 401 with a response body
  like `{"type":"error","error":{"type":"ModelError","message":"Model X not
supported"}}`. Without special handling this looks identical to a real
  authentication failure, making the root cause hard to diagnose.

  The fix adds `SessionProcessor.isModelNotSupportedError()` which parses the
  response body and detects the `ModelError` pattern from OpenCode/OpenRouter.
  When detected, a dedicated error log entry is emitted that:
  - Clearly labels the error as a model-availability issue, NOT an auth error
  - Includes the providerID, modelID, and full response body
  - Suggests using `--model <provider>/<model-id>` to specify an alternative
  - Links to the case study for further investigation

  The fix also adds 11 unit tests covering nested/flat JSON formats, real auth
  errors (should not be flagged), plain-text fallback detection, and edge cases.

  Root cause documented in `docs/case-studies/issue-208/` with the full
  1920-line log from the failing run.

## 0.16.12

### Patch Changes

- d843fb2: fix: check verbose flag at HTTP call time, not SDK creation time (#206)

  The verbose HTTP logging wrapper now checks `Flag.OPENCODE_VERBOSE` when each
  HTTP request is made, instead of when the provider SDK is created. Previously,
  the wrapper was conditionally installed at SDK creation time using
  `if (Flag.OPENCODE_VERBOSE)`, which meant that if the SDK was cached before
  the `--verbose` flag was processed by the CLI middleware, no HTTP logging would
  occur for the entire session.

  The fix always installs the fetch wrapper but makes it a no-op passthrough
  (single boolean check) when verbose mode is disabled, ensuring zero overhead
  in normal operation and reliable logging when `--verbose` is enabled.

## 0.16.11

### Patch Changes

- 5dbfc0e: feat: log HTTP response body in verbose mode for debugging provider failures (#204)

  When `--verbose` is enabled, the raw HTTP response body from LLM providers is now
  also logged. For streaming (SSE) responses, the stream is tee'd so the AI SDK receives
  the full response while a preview (up to 4000 chars) is logged asynchronously. For
  non-streaming responses, the body is buffered, logged, and the Response is reconstructed
  transparently.

  This provides the missing visibility needed to diagnose issues like empty responses,
  malformed SSE events, or error messages from providers like opencode/kimi-k2.5-free.

## 0.16.10

### Patch Changes

- 8abdac4: Fix model resolution failures and ensure JSON-only output (#200)
  - Try unlisted models instead of throwing ProviderModelNotFoundError
  - Auto-refresh models.dev cache when model not found in catalog
  - Intercept stderr to wrap Bun's plain-text errors in JSON envelope
  - Add unit tests for model fallback and JSON error wrapping
  - Add case study documentation with root cause analysis

## 0.16.9

### Patch Changes

- 47a4c9f: fix: improve error serialization and verbose debug output for model resolution
  - Added cyclic-reference-safe JSON serialization for all error output
  - Improved global error handlers with guaranteed JSON output and last-resort fallback
  - Added model resolution verbose logging for debugging
  - Restored `opencode/kimi-k2.5-free` as default model (confirmed available on models.dev)

## 0.16.8

### Patch Changes

- 732fe74: Add verbose HTTP logging for debugging provider issues and improve model-not-found error messages to list available models

## 0.16.7

### Patch Changes

- c51339d: fix: export Provider.state and improve zero-token error handling (#198)

## 0.16.6

### Patch Changes

- fix: export Provider.state and improve zero-token error handling (#198)
  - Export Provider.state from namespace so model validation actually works
    (was always throwing TypeError, causing validation to be silently skipped)
  - Publish error event when zero-token + unknown finish reason detected,
    so JSON standard output includes actionable error with model/provider info
  - Add step-level warning in processor with raw response metadata for debugging
  - Add case study analysis with timeline reconstruction and root cause analysis

## 0.16.5

### Patch Changes

- dd56300: fix: validate model argument and detect zero-token provider failures (#196)
  - Always prefer CLI model argument over yargs default to prevent silent model substitution
  - Throw on invalid provider/model format instead of falling back to defaults
  - Warn when explicit model not found in provider's model list
  - Detect zero-token responses with unknown finish reason as provider failures
  - Add case study documentation for incident analysis

## 0.16.4

### Patch Changes

- 3e487e2: Add safeguard for model argument mismatch detection

  Added a safeguard to detect and correct mismatches between yargs-parsed model arguments and actual process.argv values. This addresses issue #192 where `--model kilo/glm-5-free` was incorrectly substituted with `opencode/kimi-k2.5-free` due to potential Bun runtime cache issues.

  The safeguard:
  - Extracts the model argument directly from process.argv
  - Compares it with the yargs-parsed value
  - Logs a warning and uses the correct CLI value when a mismatch is detected

## 0.16.3

### Patch Changes

- 5a0e6d2: Update free models: replace minimax-m2.1-free with minimax-m2.5-free
  - Replace `minimax-m2.1-free` with `minimax-m2.5-free` in OpenCode Zen (M2.1 no longer free)
  - Remove `glm-4.7-free` from free models (no longer available)
  - Update Kilo Gateway free models: add GLM 4.5 Air, DeepSeek R1, update MiniMax to M2.5
  - Update provider priority lists in `getSmallModel()` function
  - Add FREE_MODELS.md comprehensive documentation

  Breaking change: Users relying on `opencode/minimax-m2.1-free` or `opencode/glm-4.7-free`
  should switch to `opencode/minimax-m2.5-free` or other free models listed in FREE_MODELS.md.

## 0.16.2

### Patch Changes

- 126fe08: fix: extract usage and finish reason from OpenRouter provider metadata

  When using OpenRouter-compatible APIs (like Kilo Gateway), the standard AI SDK usage object may be empty while the actual usage data is in `providerMetadata.openrouter.usage`. This fix adds fallback logic to extract token counts and finish reason from provider metadata.

  This enables accurate token counting and cost calculation for all OpenRouter-compatible providers including Kilo Gateway.

## 0.16.1

### Patch Changes

- 5cf47cf: fix: resolve incorrect peer dependency warning for ai@6.0.86
  - Update @openrouter/ai-sdk-provider from ^1.5.4 to ^2.2.3 (supports AI SDK v6)
  - Update @opentui/core from ^0.1.46 to ^0.1.79
  - Update @opentui/solid from ^0.1.46 to ^0.1.79

  This fixes the `warn: incorrect peer dependency "ai@6.0.86"` warning that
  appeared during `bun install` because @openrouter/ai-sdk-provider@1.x
  required ai@^5.0.0 while we use ai@^6.0.1.

  Note: The `solid-js` peer dependency warning remains due to an upstream
  issue in @opentui/solid which uses exact version pinning. This has been
  reported at https://github.com/anomalyco/opentui/issues/689

  Fixes #186

## 0.16.0

### Minor Changes

- 5024dd4: Bundle AI SDK providers to prevent runtime installation timeouts
  - Added common AI SDK providers as static dependencies
  - Created BUNDLED_PROVIDERS map to check bundled packages first
  - Fall back to dynamic installation only for non-bundled providers
  - Fixes issue where `--model kilo/glm-5-free` would hang indefinitely

  This addresses known Bun package installation issues that cause timeouts.

## 0.14.0

### Minor Changes

- 17e891f: Add --output-response-model and --summarize-session flags for auxiliary task control

  ## Changes

  ### New Flags
  1. **`--output-response-model`** (or `AGENT_OUTPUT_RESPONSE_MODEL=true`)
     When enabled, includes model information in `step_finish` parts:

     ```json
     {
       "type": "step_finish",
       "part": {
         "model": {
           "providerID": "opencode",
           "requestedModelID": "big-pickle",
           "respondedModelID": "gpt-4o-mini-2024-07-18"
         }
       }
     }
     ```

  2. **`--summarize-session`** (or `AGENT_SUMMARIZE_SESSION=true`)
     Controls AI-powered session summarization. **Disabled by default** to save tokens.
     When enabled, generates summaries using a small/cheap model.

  ### Token Savings

  By default, both `--generate-title` and `--summarize-session` are now disabled,
  which means:
  - No auxiliary models are loaded when all auxiliary tasks are disabled
  - No extra tokens are consumed for title generation or session summarization
  - Users can explicitly enable these features when needed

  ### Renamed Fields

  The model info schema now uses clearer field names:
  - `modelID` → `requestedModelID` (the model you asked for)
  - `responseModelId` → `respondedModelID` (the actual model that responded)

  This helps clarify the distinction between what was requested and what actually
  processed the request.

  Fixes #179

## 0.13.5

### Patch Changes

- 34f4877: Add unit suffixes to all time-related log fields for clarity

  Standardized all time-related log fields in retry-fetch.ts and session/retry.ts
  to include the Ms (milliseconds) suffix, making logs crystal clear and eliminating
  confusion about time units.

  Changes:
  - retry-fetch.ts: Renamed delay→delayMs, elapsed→elapsedMs, remainingTimeout→remainingTimeoutMs,
    minInterval→minIntervalMs, maxRetryTimeout→maxRetryTimeoutMs, backoffDelay→backoffDelayMs,
    maxBackoffDelay→maxBackoffDelayMs
  - session/retry.ts: Renamed elapsedTime→elapsedTimeMs, maxTime→maxTimeMs,
    backoffDelay→backoffDelayMs, maxBackoffDelay→maxBackoffDelayMs, maxCap→maxCapMs

  This is a logging-only change with no functional impact. All tests pass.

  Fixes #181

- b5d4705: fix: resolve CLI warnings by fixing root causes
  - Add package staleness check to refresh 'latest' packages after 24 hours
    - Fixes specificationVersion v2 warning by ensuring @ai-sdk/openai-compatible is updated to v2.x (with v3 spec support)
  - Change models.dev cache fallback message from 'warn' to 'info' level
    - Using bundled data is expected fallback behavior, not a warning condition

## 0.13.4

### Patch Changes

- 08d9e95: Fix rate limit wait being aborted by provider timeout (#183)

  When a rate limit (429) response includes a long retry-after header (e.g., 15 hours),
  the agent would fail with "The operation timed out." after only 5 minutes. This occurred
  because the rate limit wait shared the same AbortSignal as the provider timeout.

  Solution: Use isolated AbortController for rate limit waits that only respects the global
  AGENT_RETRY_TIMEOUT (default 7 days), not provider-level timeouts.

  Key changes:
  - Added createIsolatedRateLimitSignal() for rate limit waits
  - Rate limit waits now periodically check for user cancellation (every 10s)
  - Proper cleanup of event listeners and timers to prevent memory leaks
  - Added comprehensive timeout hierarchy documentation

## 0.13.3

### Patch Changes

- Fix rate limit wait being aborted by provider timeout (#183)

  Problem: When a rate limit (429) response includes a long retry-after header
  (e.g., 15 hours), the agent would fail with "The operation timed out."
  after only 5 minutes.

  Solution: Use isolated AbortController for rate limit waits that only respects
  the global AGENT_RETRY_TIMEOUT (default 7 days), not provider-level timeouts.

  Key changes:
  - Added createIsolatedRateLimitSignal() for rate limit waits
  - Rate limit waits now periodically check for user cancellation (every 10s)
  - Proper cleanup of event listeners and timers to prevent memory leaks
  - Added comprehensive timeout hierarchy documentation

  Fixes #183

## 0.13.2

### Patch Changes

- a58734d: Fix ProviderModelNotFoundError for newly added models like kimi-k2.5-free

  When the models.dev cache was missing or stale, the refresh() call was not awaited,
  causing the agent to use outdated/empty cache data. This led to ProviderModelNotFoundError
  for models that exist in the remote API but weren't in the local cache.

  The fix ensures that:
  - When no cache exists (first run): await refresh() before proceeding
  - When cache is stale (> 1 hour old): await refresh() to get updated model list
  - When cache is fresh: trigger background refresh but use cached data immediately

  Fixes #175

## 0.13.1

### Patch Changes

- 198d941: Fix indefinite hang when using Kilo provider by adding timeout to BunProc.run (#173)
  - Add DEFAULT_TIMEOUT_MS (2 minutes) for subprocess commands
  - Add INSTALL_TIMEOUT_MS (60 seconds) for package installation
  - Create TimeoutError for better error handling and retry logic
  - Add retry logic for timeout errors (up to 3 attempts)
  - Add helpful error messages for timeout and recovery scenarios

  This prevents indefinite hangs caused by known Bun package manager issues:
  - HTTP 304 response handling (oven-sh/bun#5831)
  - Failed dependency fetch (oven-sh/bun#26341)
  - IPv6 configuration issues

## 0.13.0

### Minor Changes

- aa9e354: Fix Kilo provider integration: correct API endpoint, SDK, model IDs, and add device auth support (#171)
  - Fix base URL from /api/gateway to /api/openrouter
  - Switch SDK from @ai-sdk/openai-compatible to @openrouter/ai-sdk-provider
  - Fix all model ID mappings to match actual Kilo API identifiers
  - Add Kilo device auth plugin for `agent auth login`
  - Add required Kilo headers (User-Agent, X-KILOCODE-EDITORNAME)

## 0.12.3

### Patch Changes

- c7a5154: fix: Skip malformed SSE events instead of crashing (AI_JSONParseError)

  When AI gateways (e.g. OpenCode Zen) corrupt SSE stream chunks when proxying
  provider responses (e.g. Kimi K2.5), the Vercel AI SDK emits an error event
  with AI_JSONParseError but continues the stream. Previously, the processor
  threw on all error events, terminating the session.

  Now, following the OpenAI Codex approach (skip-and-continue), the processor
  detects JSONParseError in stream error events, logs a warning, and continues
  processing subsequent valid chunks. This prevents a single corrupted SSE event
  from terminating an entire session.
  - Skip JSONParseError in processor.ts stream error handler (Codex approach)
  - Remove StreamParseError retry infrastructure (skip, don't retry)
  - Add case study with comparison of 4 CLI agents (Codex, Gemini, Qwen, OpenCode)
  - Filed upstream issues: vercel/ai#12595, anomalyco/opencode#13579

  Fixes #169

## 0.12.2

### Patch Changes

- fix: Retry on stream parse errors (AI_JSONParseError)

  Add StreamParseError as a retryable error type to handle malformed JSON in SSE streams
  from AI providers. This fixes premature retry failures when providers return corrupted
  streaming responses (e.g., concatenated SSE chunks, invalid JSON).

  Changes:
  - Add StreamParseError type with isRetryable: true
  - Detect AI_JSONParseError, JSON parsing failures, and malformed JSON errors
  - Retry stream parse errors with exponential backoff (1s, 2s, 4s up to 3 retries)
  - Add streamParseErrorDelay() function for consistent retry timing
  - Add comprehensive test coverage for StreamParseError detection

  This ensures the agent's 7-day retry window works for all transient errors,
  not just HTTP 429 rate limits and socket errors.

  Fixes #169

## 0.12.1

### Patch Changes

- 9b072ca: Fix explicit provider/model routing for Kilo provider

  When users specify an explicit provider/model combination like `kilo/glm-5-free`, the system now correctly uses that provider instead of silently falling back to the default (opencode).
  - Add resolveShortModelName() to route short model names to providers
  - Add parseModelWithResolution() for model string parsing with resolution
  - Modify prompt.ts to throw error instead of falling back on explicit provider
  - Add getAlternativeProviders() for rate limit fallback on shared models
  - Document free model distribution between OpenCode and Kilo

- ed7f9fc: fix: Time-based retry for rate limits at fetch level

  Implement custom fetch wrapper to handle HTTP 429 (rate limit) responses at the HTTP layer,
  ensuring the agent's time-based retry configuration is respected instead of the AI SDK's
  fixed retry count (3 attempts).

  Changes:
  - Add RetryFetch wrapper that intercepts 429 responses before AI SDK's internal retry
  - Parse retry-after and retry-after-ms headers from server responses
  - Use exponential backoff when no header is present (up to 20 minutes per retry)
  - Respect AGENT_RETRY_TIMEOUT (default: 7 weeks) as global timeout
  - Add AGENT_MIN_RETRY_INTERVAL (default: 30 seconds) to prevent rapid retry attempts
  - Retry network errors (socket/connection issues) with exponential backoff
  - Compose with existing custom fetch functions (OAuth, timeout wrappers)

  This fixes the issue where the AI SDK exhausted its 3 retry attempts before the agent's
  retry logic could wait for the server's retry-after period (e.g., 64 minutes).

  Fixes #167

## 0.12.0

### Minor Changes

- 89e466d: Add Kilo Gateway provider with free models support
  - Add Kilo Gateway provider with 6 free models (GLM-5, GLM 4.7, Kimi K2.5, MiniMax M2.1, Giga Potato, Trinity Large Preview)
  - GLM-5 is the flagship free model with 202K context window
  - OpenAI-compatible API at https://api.kilo.ai/api/gateway
  - No API key required for free models
  - Add comprehensive documentation for Kilo Gateway usage

## 0.11.0

### Minor Changes

- f47d0b2: Add --generate-title flag and enhanced retry logic with exponential backoff
  - Add `--generate-title` CLI option (disabled by default) to save tokens on title generation
  - Implement retry with exponential backoff up to 20 minutes per retry, 7 days total timeout
  - Add `--retry-timeout` option to configure maximum retry duration (default: 7 days)
  - Respect retry-after headers from API responses
  - Add jitter to prevent thundering herd on retries
  - Track retry state per error type (different errors reset the timer)

## 0.10.2

### Patch Changes

- feat: Add --generate-title flag to control session title generation (disabled by default)

  Session title generation is now disabled by default to save tokens and prevent rate limit
  issues when using free tier models. Enable it with the --generate-title CLI flag or
  AGENT_GENERATE_TITLE=true environment variable.

  See: https://github.com/link-assistant/agent/issues/157

- feat: Enhanced retry logic with configurable timeout and retry-after header support

  Improved rate limit handling with:
  - Respect retry-after headers from API providers (capped to 20 min max per retry)
  - Configurable total retry timeout via --retry-timeout or AGENT_RETRY_TIMEOUT (default: 7 days)
  - Configurable max single retry delay via AGENT_MAX_RETRY_DELAY (default: 20 minutes)
  - Added jitter to prevent thundering herd when multiple requests retry
  - Retry state tracking per session with automatic reset on different error types

  See: https://github.com/link-assistant/agent/issues/157

## 0.10.0

### Minor Changes

- 77d80f7: Add Qwen Coder OAuth subscription support
  - Add QwenPlugin and AlibabaPlugin to auth plugins with OAuth device flow
  - Support Qwen Coder subscription via OAuth (device flow) with free tier
  - Add token refresh support for automatic credential renewal
  - Add custom provider loaders for qwen-coder and alibaba in provider.ts
  - Both "Qwen Coder" and "Alibaba" menu items available in auth login

### Patch Changes

- 7ffcf71: fix: display CLI help text on stdout instead of stderr

  When running `agent auth` without a subcommand, the help text was displayed
  on stderr, causing it to appear in red in many terminals. Help text is
  informational and should go to stdout, following the industry standard
  behavior of CLI tools like git, gh, and npm.

## 0.9.0

### Minor Changes

- feat(google): Improve Google AI subscription support via Cloud Code API

  Implements proper Google AI subscription authentication with the following improvements:
  - Add user onboarding flow (loadCodeAssist + onboardUser) for automatic tier provisioning
  - Add alt=sse query parameter for streaming requests (matching Gemini CLI behavior)
  - Add thoughtSignature injection for Gemini 3+ function calls to prevent 400 errors
  - Add retry logic with exponential backoff for transient 429/503 errors
  - Add project context caching to avoid repeated onboarding API calls
  - Support configurable Cloud Code API endpoint via CODE_ASSIST_ENDPOINT env var
  - Use dynamic package version in x-goog-api-client header
  - Add comprehensive case study analysis for issue #102

  These changes align the implementation with the official Gemini CLI and opencode-gemini-auth plugin,
  enabling reliable subscription-based access without requiring API keys.

## 0.8.22

### Patch Changes

- a40b7fa: Changed default model from opencode/gpt-5-nano to opencode/kimi-k2.5-free

  Updated free models list in order of recommendation:
  1. kimi-k2.5-free (best recommended - new default)
  2. minimax-m2.1-free
  3. gpt-5-nano
  4. glm-4.7-free
  5. big-pickle

  Added deprecation warning for grok-code model which is no longer included as a free model in OpenCode Zen subscription.

## 0.8.21

### Patch Changes

- 06a17f0: fix: make toModelMessage async for AI SDK 6.0 compatibility

  The AI SDK 6.0 changed convertToModelMessages() from synchronous to asynchronous,
  which caused "Spread syntax requires ...iterable[Symbol.iterator] to be a function"
  errors when spreading the result.

  Changes:
  - Make MessageV2.toModelMessage async and await convertToModelMessages
  - Update all callers in prompt.ts, compaction.ts, summary.ts to await

  Fixes #155

## 0.8.20

### Patch Changes

- d03e32f: Fix process name to show as 'agent' instead of 'bun' in top/ps using platform-specific system calls

  The previous fix using process.title/process.argv0 did not work in Bun because Bun does not implement the process.title setter. This fix uses Bun's FFI to call prctl(PR_SET_NAME) on Linux and pthread_setname_np on macOS, which correctly sets the kernel-level process name visible in top, ps, and htop.

## 0.8.19

### Patch Changes

- 5ce1b0a: Fix crash when providers return undefined usage data. Handle AI SDK TypeError for input_tokens gracefully and upgrade AI SDK to v6.0.1 which includes upstream fix. Also ensure unhandled rejections exit with code 1 instead of code 0.

## 0.8.18

### Patch Changes

- 27834ef: Improve ProviderModelNotFoundError with helpful suggestions for OpenRouter models when provider is not found

## 0.8.17

### Patch Changes

- c0b2032: Fix ZodError in session processor when tool execution fails
  - Change tool error status from 'failed' to 'error' in processor.ts to match ToolStateError Zod schema
  - Fix cleanup loop to use 'error' status consistently with the discriminated union definition
  - Update event-handler.js to check for 'error' status instead of 'failed'
  - Add case study analysis for issue #149 documenting root cause and fix

## 0.8.16

### Patch Changes

- dc1d090: Improve installation instructions with step-by-step guide and troubleshooting
  - Add numbered step-by-step installation instructions for JavaScript/Bun version
  - Add explicit `source ~/.bashrc` step to reload shell configuration after Bun installation
  - Add verification commands (`bun --version`, `agent --version`) to confirm successful installation
  - Add comprehensive troubleshooting section covering common installation issues
  - Add Rust installation prerequisites and verification steps
  - Add case study documentation analyzing installation UX improvements (issue #136)

## 0.8.15

### Patch Changes

- 10b2888: Add stream timeout to prevent agent CLI from hanging indefinitely when LLM API connections stall. Configurable via AGENT_STREAM_CHUNK_TIMEOUT_MS (default: 2min) and AGENT_STREAM_STEP_TIMEOUT_MS (default: 10min) environment variables.

## 0.8.14

### Patch Changes

- 5a9f0de: Fix process name to show as 'agent' instead of 'bun' in process monitoring tools

  This change sets both process.title and process.argv0 to 'agent' at CLI startup,
  ensuring the process appears as 'agent' instead of 'bun' in monitoring tools like top and ps.

## 0.8.13

### Patch Changes

- 7cff63f: Add automatic retry for timeout errors with 30s, 60s, 120s intervals

  Previously, when an API request timed out (DOMException TimeoutError from AbortSignal.timeout()),
  the agent would fail immediately. Now, timeout errors are automatically retried up to 3 times
  with increasing delays of 30, 60, and 120 seconds.

  This handles all retryable HTTP statuses (408, 409, 429, 500+) via existing APIError retry logic,
  plus the new TimeoutError for connection-level timeouts.

## 0.8.11

### Patch Changes

- f5513da: Add OpenRouter documentation guide with detailed configuration instructions
- 7dc074b: Add uninstallation instructions to README
  - Add instructions for removing the agent package (global and local)
  - Add instructions for completely removing Bun from the system
  - Include information about cleaning up shell configuration files

## 0.8.10

### Patch Changes

- 7748404: Fix CLI output streams to follow Unix conventions
  - Route normal output (status, events, data, logs, warnings) to stdout
  - Route error messages only to stderr
  - Add `type` field to all JSON output for easy parsing
  - Support `--compact-json` flag and `AGENT_CLI_COMPACT` env var for NDJSON format
  - Flatten log format from `{ "log": { ... } }` to `{ "type": "log", ... }`

## 0.8.9

### Patch Changes

- 6029187: Handle AI SDK unified/raw format in toFinishReason
  - Added handling for `unified` field in `toFinishReason()` function
  - AI SDK may return finishReason as `{unified: "tool-calls", raw: "tool_calls"}`
  - Previously this caused JSON.stringify fallback, breaking loop exit condition
  - Agent now correctly continues processing after tool calls

  Fixes #129

## 0.8.7

### Patch Changes

- c92e114: Fix toNumber returning NaN for undefined values and extract nested cache/reasoning tokens
  - Changed `toNumber()` to return 0 instead of NaN for undefined/null inputs (issue #127)
  - This fixes alarming debug logs like "toNumber error - returning NaN" for optional fields
  - Added extraction of `cacheRead` from nested `inputTokens` object
  - Added extraction of `reasoning` from nested `outputTokens` object
  - This enables proper token tracking for providers like `opencode/grok-code` that nest these values

## 0.8.6

### Patch Changes

- 8ef7cfa: Handle object types for token counts and finishReason
  - Enhanced `toNumber()` to extract `total` from objects with that field
  - Added `toFinishReason()` to safely convert object/string finishReason values to string
  - Updated `processor.ts` to use the new `toFinishReason()` function
  - Fixes ZodError crashes on Ubuntu with newer Bun versions (1.3.6+)

  Fixes #125

## 0.8.5

### Patch Changes

- d5bbb18: Fix shields.io badge URL in GitHub release notes
  - Fixed badge URL generation that was broken by tag prefixes (js-, rust-)
  - The `format-github-release.mjs` script now passes `v${version}` instead of the full tag
  - This ensures the badge URL contains only the version number (e.g., `0.8.4`) without prefix
  - See `docs/case-studies/issue-123` for detailed root cause analysis

  Fixes #123

## 0.8.4

### Patch Changes

- afcd2f8: Fix GitHub release style to match template repository standards
  - Fix release name format to use `[js]` prefix instead of `js ` (e.g., `[js] 0.8.4` instead of `js 0.8.4`)
  - Fix changelog path for js releases to use `js/CHANGELOG.md` instead of root `CHANGELOG.md`
  - This ensures release descriptions contain actual changelog content with PR links and npm badges

  Fixes #121

## 0.8.3

### Patch Changes

- e869df7: Fix DecimalError crash in getUsage() when token data contains objects
  - Add safe() wrapper function to sanitize numeric inputs before Decimal.js
  - Wrap all token calculations with safe() to handle NaN, Infinity, and objects
  - Add try-catch around cost calculation as additional safety measure
  - Add comprehensive unit tests for edge cases

  Fixes #119

## 0.8.2

### Patch Changes

- 4146833: Add language-specific README.md files for JavaScript and Rust implementations
  - Create js/README.md with npm-specific documentation (installation, development, publishing)
  - Create rust/README.md with cargo-specific documentation (build, features, status)
  - Update root README.md to serve as common entry point for both implementations
  - Update package.json files array to include js/README.md for npm package

## 0.8.1

### Patch Changes

- 4f4e6e7: Add publish verification and failure detection to prevent false positives

  The npm publish script now detects failures even when changeset publish exits with code 0. This prevents the CI from falsely reporting success when packages fail to publish.

## 0.8.0

### Minor Changes

- bdb2446: feat: Add Rust CLI implementation with JavaScript reorganization
  - Reorganized JavaScript files from src/ to js/src/ for clearer project structure
  - Moved all JS config files to js/ folder for complete isolation
  - Created separate CI/CD pipelines (js.yml and rust.yml)
  - Created complete Rust implementation of the agent CLI in rust/ folder
  - Added rust/changelog.d/ for Rust changelog fragments
  - Documented lessons learned in docs/case-studies/issue-104/
