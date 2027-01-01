import { protocols } from '../json-standard/wire.ts';
import { sharedOption } from '../config/shared-options.js';
import {
  getDefaultModel,
  getDefaultCompactionModel,
  getDefaultCompactionModels,
  getDefaultCompactionSafetyMarginPercent,
} from './defaults.ts';
import { reasoningEfforts } from '../session/completion-overrides.ts';

/**
 * Yargs builder for the default `run` command options.
 * Extracted from index.js to keep file size under 1000 lines.
 */
export function buildRunOptions(yargs, defaultOptions = {}) {
  const defaultModel = getDefaultModel(defaultOptions);
  const defaultCompactionModel = getDefaultCompactionModel(defaultOptions);
  const defaultCompactionModels = getDefaultCompactionModels(defaultOptions);
  const defaultCompactionSafetyMarginPercent =
    getDefaultCompactionSafetyMarginPercent(defaultOptions);

  const parser = yargs
    .option('model', {
      ...sharedOption('model'),
      description: 'Model to use in format providerID/modelID',
      default: defaultModel,
    })
    .option('protocol', {
      type: 'string',
      choices: protocols,
      requiresArg: true,
      description:
        'Headless input and output preset. Omit to retain the current CLI format.',
    })
    .option('wire-format', {
      type: 'string',
      choices: ['json', 'lino'],
      description:
        'One JSON or Links Notation record per line for input and output.',
    })
    .option('tool-preset', {
      type: 'string',
      choices: ['current', 'opencode', 'codex', 'pi'],
      description:
        'Built-in tool set, independent of the protocol (default current).',
    })
    .option('prompt-preset', {
      type: 'string',
      choices: ['current', 'minimal', 'empty'],
      description:
        'Base instructions. --system-message and its file override take precedence.',
    })
    .option('json-standard', {
      type: 'string',
      description:
        'Legacy opencode (default), claude, or a named Codex, Pi or unified protocol',
      default: 'opencode',
      choices: ['opencode', 'claude', ...protocols.slice(1)],
    })
    .option('json-schema', {
      type: 'string',
      requiresArg: true,
      description:
        'Require a schema-valid final answer. Accepts a JSON Schema file or inline JSON.',
    })
    .option('lino-schema', {
      type: 'string',
      requiresArg: true,
      description:
        'Require a structured final answer with a Links Notation schema file or inline schema.',
    })
    .option('output-format', {
      type: 'string',
      alias: 'format',
      description:
        'Output encoding "json" or "lino", or "stream-json" for Claude NDJSON',
      choices: ['json', 'stream-json', 'lino'],
    })
    .option('input-format', {
      type: 'string',
      description:
        'Read text, stream-json frames or line-delimited Links Notation (lino)',
      default: 'text',
      choices: ['text', 'stream-json', 'lino'],
    })
    .option('system-message', {
      type: 'string',
      description: 'Full override of the system message',
    })
    .option('system-message-file', {
      type: 'string',
      description: 'Full override of the system message from file',
    })
    .option('append-system-message', {
      type: 'string',
      description: 'Append to the default system message',
    })
    .option('append-system-message-file', {
      type: 'string',
      description: 'Append to the default system message from file',
    })
    .option('server', {
      type: 'boolean',
      description: 'Run in server mode (default)',
      default: true,
    })
    .option('verbose', {
      ...sharedOption('verbose'),
      description:
        'Enable verbose mode to debug API requests (shows system prompt, token counts, etc.)',
    })
    .option('dry-run', {
      ...sharedOption('dry-run'),
      description:
        'Simulate operations without making actual API calls or package installations (useful for testing)',
    })
    .option('use-existing-claude-oauth', {
      type: 'boolean',
      description:
        'Use existing Claude OAuth credentials from ~/.claude/.credentials.json (from Claude Code CLI)',
      default: false,
    })
    .option('prompt', {
      alias: 'p',
      type: 'string',
      description: 'Prompt message to send directly (bypasses stdin reading)',
    })
    .option('disable-stdin', {
      type: 'boolean',
      description:
        'Disable stdin streaming mode (requires --prompt or shows help)',
      default: false,
    })
    .option('stdin-stream-timeout', {
      type: 'number',
      description:
        'Optional timeout in milliseconds for stdin reading (default: no timeout)',
    })
    .option('auto-merge-queued-messages', {
      type: 'boolean',
      description:
        'Enable auto-merging of rapidly arriving input lines into single messages (default: true)',
      default: true,
    })
    .option('interactive', {
      type: 'boolean',
      description:
        'Enable interactive mode to accept manual input as plain text strings (default: true). Use --no-interactive to only accept JSON input.',
      default: true,
    })
    .option('always-accept-stdin', {
      type: 'boolean',
      description:
        'Keep accepting stdin input even after the agent finishes work (default: true). Use --no-always-accept-stdin for single-message mode.',
      default: true,
    })
    .option('compact-json', {
      type: 'boolean',
      description:
        'Output compact JSON (single line) instead of pretty-printed JSON (default: false). Useful for program-to-program communication.',
      default: false,
    })
    .option('resume', {
      ...sharedOption('resume'),
      description:
        'Resume a specific session by ID. By default, forks the session with a new UUID. Use --no-fork to continue in the same session.',
    })
    .option('continue', {
      alias: 'c',
      type: 'boolean',
      description:
        'Continue the most recent session. By default, forks the session with a new UUID. Use --no-fork to continue in the same session.',
      default: false,
    })
    .option('no-fork', {
      type: 'boolean',
      description:
        'When used with --resume or --continue, continue in the same session without forking to a new UUID.',
      default: false,
    });

  const normalizedParser =
    typeof parser.middleware === 'function'
      ? parser.middleware((argv) => {
          if (argv.fork === false) {
            argv['no-fork'] = true;
            argv.noFork = true;
          }
          if (
            argv.protocol ||
            !['claude', 'opencode'].includes(
              argv['json-standard'] ?? 'opencode'
            )
          ) {
            return;
          }
          if (argv.outputFormat === 'stream-json') {
            argv['json-standard'] = 'claude';
            argv.jsonStandard = 'claude';
          } else if (
            argv.outputFormat === 'json' ||
            argv.outputFormat === 'lino'
          ) {
            argv['json-standard'] = 'opencode';
            argv.jsonStandard = 'opencode';
          }
        }, true)
      : parser;

  return (
    normalizedParser
      .option('generate-title', {
        type: 'boolean',
        description:
          'Generate session titles using AI (default: false). Disabling saves tokens and prevents rate limit issues.',
        default: false,
      })
      .option('retry-timeout', {
        type: 'number',
        description:
          'Maximum total retry time in seconds for rate limit errors (default: 604800 = 7 days)',
      })
      .option('retry-on-rate-limits', {
        type: 'boolean',
        description:
          'Retry AI completions API requests when rate limited (HTTP 429). Use --no-retry-on-rate-limits in integration tests to fail fast instead of waiting.',
        default: true,
      })
      .option('output-response-model', {
        type: 'boolean',
        description: 'Include model info in step_finish output',
        default: true,
      })
      .option('summarize-session', {
        type: 'boolean',
        description:
          'Generate AI session summaries (default: true). Use --no-summarize-session to disable. Automatically off for a model declared as having no context limit (`unlimited: true` or `limit.context: null` in the provider config).',
        default: true,
      })
      .option('conversation-history-as-a-file-link', {
        type: 'boolean',
        default: false,
        description:
          'Link a private full history file in the system prompt and roll context. Add --auto-compaction to summarize before rolling.',
      })
      .option('auto-compaction', {
        type: 'boolean',
        description:
          'Automatically compact context on overflow or before rolling. Defaults to off with file-linked history, on otherwise.',
      })
      .option('save-compaction-checkpoints', {
        type: 'boolean',
        default: false,
        description:
          'Mark successful compactions in the conversation and link a private checkpoint index for selective recall.',
      })
      .option('conversation-summary', {
        type: 'boolean',
        default: false,
        description:
          'Experimental. Update a running conversation summary after each successful compaction using one extra model call.',
      })
      .option('conversation-history-mode', {
        type: 'string',
        choices: ['continuous', 'reset'],
        default: 'continuous',
        description:
          'Drop oldest messages continuously or reset the history at the threshold.',
      })
      .option('conversation-history-context-percent', {
        type: 'number',
        requiresArg: true,
        default: 75,
        description:
          'Estimated percentage of model context for the input window (0 < percent <= 100).',
      })
      .option('conversation-history-min-messages', {
        type: 'number',
        requiresArg: true,
        default: 1,
        description:
          'Minimum recent messages to retain in continuous mode, even over budget.',
      })
      .option('conversation-history-max-messages', {
        type: 'number',
        requiresArg: true,
        description:
          'Optional maximum number of recent messages before rolling.',
      })
      .option('conversation-history-format', {
        type: 'string',
        choices: ['json', 'jsonl', 'lino'],
        default: 'jsonl',
        description: 'History file encoding, independent of stdin and stdout.',
      })
      .option('conversation-history-standard', {
        type: 'string',
        choices: protocols,
        default: 'unified-opencode',
        description: 'History record standard, independent of --protocol.',
      })
      .option('compaction-model', {
        type: 'string',
        description:
          'Model to use for context compaction and session summaries, in format providerID/modelID. Use "same" to use the base model. Default: kilo/nemotron-3.5-super-vl-free (free, Kilo authentication recommended, 1M context), which falls back to the --model model when --model points at another provider. Overridden by --compaction-models if both are specified.',
        default: defaultCompactionModel,
      })
      .option('compaction-models', {
        type: 'string',
        description:
          'Ordered cascade of compaction models in links notation sequence format: "(model1 model2 ... same)". ' +
          "Models are tried from smallest/cheapest context to largest. If used context exceeds a model's limit or its rate limit is reached, the next model is tried. " +
          'The special value "same" uses the base model. Overrides --compaction-model when specified. ' +
          'The default cascade is Kilo-specific: when --model points at another provider, its entries from other providers are dropped so secondary calls inherit --model. A cascade given explicitly is used as written.',
        default: defaultCompactionModels,
      })
      .option('compaction-safety-margin', {
        type: 'number',
        description:
          'Safety margin (%) of usable context window before triggering compaction. Only applies when the compaction model has equal or smaller context than the base model. Default: 25.',
        default: defaultCompactionSafetyMarginPercent,
      })
      .option('temperature', {
        type: 'number',
        description:
          'Override the temperature for model completions. When not set, the default per-model temperature is used.',
      })
      .option('reasoning-effort', {
        choices: reasoningEfforts,
        requiresArg: true,
        description: 'Set reasoning effort for models that support it.',
      })
      .option('max-output-tokens', {
        type: 'number',
        requiresArg: true,
        coerce(value) {
          if (!Number.isSafeInteger(value) || value <= 0) {
            throw new Error('--max-output-tokens must be a positive integer');
          }
          return value;
        },
        description: 'Cap output tokens per model request.',
      })
      .option('read-only', {
        type: 'boolean',
        description:
          'Enforceable read-only / planning mode. Disables all filesystem-mutating and shell tools (bash, edit, write, multiedit, patch) so the agent can only read, search and plan. Maps to agent-commander --read-only.',
        default: false,
      })
      .option('disable-tools', {
        type: 'string',
        description:
          'Comma-separated list of tool ids to disable (e.g. "bash,write,edit"). Disabled tools are never exposed to the model and are rejected if invoked via batch.',
      })
      .option('permission-mode', {
        type: 'string',
        choices: ['auto', 'plan', 'readonly', 'ask'],
        description:
          'Permission policy for mutating tools. "auto" (default) allows everything; "plan" allows read-only shell and asks before mutations; "readonly" denies all mutations; "ask" asks before every mutating tool. Approvals are driven over JSON (permission_request / permission_response).',
        default: 'auto',
      })
      .option('permission', {
        type: 'string',
        description:
          'OpenCode-compatible permission override as JSON, merged on top of --permission-mode. Example: \'{"edit":"ask","bash":{"git push*":"ask","*":"allow"},"webfetch":"allow"}\'.',
      })
      // Compatibility switches (issue #335). They are resolved (together with
      // their LINK_ASSISTANT_AGENT_* env vars) by initConfig() in
      // src/config/config.ts; they are declared here so they show up in --help.
      // No defaults here, so an env var is not shadowed by a yargs default.
      .option('bash-shell', {
        type: 'string',
        description:
          'Shell for the bash tool: "auto" (default, $SHELL if POSIX, else bash, else /bin/sh), "legacy" (/bin/sh as before) or a shell path. Env: LINK_ASSISTANT_AGENT_BASH_SHELL',
      })
      .option('legacy-tool-output', {
        type: 'boolean',
        description:
          'Restore previous tool output formats (empty edit/write output, head-truncated bash output, empty read past EOF). Env: LINK_ASSISTANT_AGENT_LEGACY_TOOL_OUTPUT',
      })
      .option('legacy-edit-matching', {
        type: 'boolean',
        description:
          'Restore previous edit matching (empty oldString overwrites a file, loose fuzzy thresholds). Env: LINK_ASSISTANT_AGENT_LEGACY_EDIT_MATCHING',
      })
      .option('glob-follow-symlinks', {
        type: 'boolean',
        description:
          'Follow symlinked directories in glob and ls (previous behaviour). Env: LINK_ASSISTANT_AGENT_GLOB_FOLLOW_SYMLINKS',
      })
      .option('grep-hidden', {
        type: 'boolean',
        description:
          'Search hidden files in grep (default true; --no-grep-hidden restores previous behaviour). Env: LINK_ASSISTANT_AGENT_GREP_HIDDEN',
      })
      .option('grep-timeout-ms', {
        type: 'number',
        description:
          'Timeout of one grep search in ms (default 30000, 0 = none). Env: LINK_ASSISTANT_AGENT_GREP_TIMEOUT_MS',
      })
      .option('read-max-lines', {
        type: 'number',
        description:
          'Max lines one read call returns (default 2000, 0 = no cap). Env: LINK_ASSISTANT_AGENT_READ_MAX_LINES',
      })
      .option('read-max-bytes', {
        type: 'number',
        description:
          'Max bytes one read call returns (default 51200, 0 = no cap). Env: LINK_ASSISTANT_AGENT_READ_MAX_BYTES',
      })
      .option('legacy-error-names', {
        type: 'boolean',
        description:
          'Report ContextOverflowError as APIError in JSON output (previous name). Env: LINK_ASSISTANT_AGENT_LEGACY_ERROR_NAMES',
      })
      .option('legacy-token-usage', {
        type: 'boolean',
        description:
          'Report tokens.output including reasoning tokens (previous accounting). Env: LINK_ASSISTANT_AGENT_LEGACY_TOKEN_USAGE',
      })
      .option('legacy-loop-exit', {
        type: 'boolean',
        description:
          'End the turn on a "stop" finish even if tools ran in that step (previous behaviour). Env: LINK_ASSISTANT_AGENT_LEGACY_LOOP_EXIT',
      })
      .option('mcp-connect-timeout', {
        type: 'number',
        description:
          'Default MCP connect/initialize timeout in ms (default 30000, 0 = none). Env: LINK_ASSISTANT_AGENT_MCP_CONNECT_TIMEOUT',
      })
  );
}
