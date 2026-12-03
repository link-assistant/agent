# Agent tool and session links

## Tool catalogue

Run `agent tools > agent-tools.lino` to export the catalogue. The npm package
also contains `src/tool/catalogue.lino`. In the Agent checkout, regenerate the
checked-in file from the runtime definitions with
`bun js/src/index.js tools > js/src/tool/catalogue.lino`.

The catalogue identifies version `agent.tool-catalogue.v1`. Links with source
`agent.tools` enumerate the tools. Each tool's `.parameters-link` and
`.prompt-link` point to its parameter schema and prompt. The parameter schema
uses named duplets for typed JSON values. A container points to its first
entry, and each entry pairs a property or array element with the next entry.
The schema exposes property names, required fields, types and other JSON Schema
constraints. The catalogue includes built-in internal tools alongside the
registered tools and labels each accordingly. Project-specific agent lists,
plugins and MCP tools are resolved by the running instance.

## Session storage

Sessions, messages and parts share the response cache directory at
`$XDG_DATA_HOME/link-assistant-agent/api-cache`, defaulting to
`~/.local/share/link-assistant-agent/api-cache`. The `sessions` subdirectory
stores one versioned `.lino` record for each session, message or part. The
root links carry the containment keys. Each record links to its fields and
order, and relevant records link to their owning session or parent. Time
remains in the record's linked fields.

Imported and supplied IDs are preserved. Agent derives new IDs from their
parent and structural position where available. For events that can repeat
with identical structure, Agent includes a distinct occurrence in the
address. The order link preserves insertion order through streaming updates
and lets history, forks and reverts work with both formats.

A part can declare `sessionRefs` containing session IDs. Each reference
becomes a duplet with predicate `agent.references-session`. The task tool's
recorded child session ID also produces this link. References can point in
either direction across sessions. Reading a record follows its own fields
and returns reference IDs for callers to resolve.

An idempotent migration copies existing JSON records into links while
preserving their IDs and history order. Agent reads legacy JSON when a link
record is absent. Existing response cache entries in the old package-local
directory remain readable.

## Configuration vocabulary

The npm package ships the versioned definition in
`src/config/shared-options.lino`. The common definitions cover `verbose`,
`dry-run`, `model` and `resume`, including the shared `-r` alias. Agent
and compatible `lino-arguments` consumers can use them with their own help
and aliases.

```js
import { sharedOption } from '@link-assistant/agent/src/config/shared-options.js';

const createYargsConfig = (yargs) =>
  yargs.option('resume', {
    ...sharedOption('resume'),
    description: 'Resume from a previous session ID',
  });
```

`lino-arguments` keeps its normal resolution order of CLI flags, environment
variables, `.lenv`, and defaults. Application-specific options and dynamic
model defaults are supplied by the consuming CLI.

## Verification

- `bun test js/tests/lino-ontology.ts` checks catalogue regeneration,
  argument precedence and migration through the session APIs, including
  history with out-of-order IDs, forks, revert, and cross-session links.
- `cargo run --locked --manifest-path experiments/issue-347/formal-ai-parser/Cargo.toml`
  checks catalogue traversal and the task schema using the
  [parser version used by Formal AI](https://github.com/link-assistant/formal-ai/blob/40752e93dcc6178ccdc22e6866723141d33af9fd/rust/Cargo.toml).
- `node experiments/issue-347/hive-mind-config.mjs /path/to/hive-mind/src`
  exercises all four definitions through
  [Hive Mind's CLI argument resolver](https://github.com/link-assistant/hive-mind/blob/284977c3f0849590c30807d2868b3a25262a44ec/src/cli-arguments.lib.mjs).
  The Hive Mind checkout needs its npm dependencies installed. Its production
  option definitions still use Hive Mind's current configuration. Consumer
  adoption is tracked in [Hive Mind #4226](https://github.com/link-assistant/hive-mind/issues/4226).
