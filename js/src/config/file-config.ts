import { Log } from '../util/log';
import path from 'path';
import os from 'os';
import z from 'zod';
import { Filesystem } from '../util/filesystem';
import { ModelsDev } from '../provider/models';
import { mergeDeep, pipe } from 'remeda';
import { Global } from '../global';
import fs from 'fs/promises';
import { lazy } from '../util/lazy';
import { NamedError } from '../util/error';
import { config } from './config';
import { Auth } from '../auth';
import { createVerboseFetch } from '../util/verbose-fetch';
import {
  type ParseError as JsoncParseError,
  parse as parseJsonc,
  printParseErrorCode,
} from 'jsonc-parser';
import { Instance } from '../project/instance';
import { ConfigMarkdown } from './markdown';

export namespace Config {
  const log = Log.create({ service: 'config' });
  const verboseFetch = createVerboseFetch(fetch, { caller: 'config' });

  /**
   * Automatically migrate .opencode directories to .link-assistant-agent
   * This ensures a smooth transition for both file system configs and environment variables.
   * Once .link-assistant-agent exists, we stop reading from .opencode.
   */
  async function migrateConfigDirectories() {
    // Find all .opencode and .link-assistant-agent directories in the project hierarchy
    const allDirs = await Array.fromAsync(
      Filesystem.up({
        targets: ['.link-assistant-agent', '.opencode'],
        start: Instance.directory,
        stop: Instance.worktree,
      })
    );

    const newConfigDirs = allDirs.filter((d) =>
      d.endsWith('.link-assistant-agent')
    );
    const oldConfigDirs = allDirs.filter((d) => d.endsWith('.opencode'));

    // For each old config directory, check if there's a corresponding new one
    for (const oldDir of oldConfigDirs) {
      const parentDir = path.dirname(oldDir);
      const newDir = path.join(parentDir, '.link-assistant-agent');

      // Check if the new directory already exists at the same level
      const newDirExists = newConfigDirs.includes(newDir);

      if (!newDirExists) {
        try {
          // Perform migration by copying the entire directory
          log.info(() => ({
            message: `Migrating config from ${oldDir} to ${newDir} for smooth transition`,
          }));

          // Use fs-extra style recursive copy
          await copyDirectory(oldDir, newDir);

          log.info(() => ({
            message: `Successfully migrated config to ${newDir}`,
          }));
        } catch (error) {
          log.error(() => ({
            message: `Failed to migrate config from ${oldDir}:`,
            error,
          }));
          // Don't throw - allow the app to continue with the old config
        }
      }
    }

    // Also migrate global config if needed
    const oldGlobalPath = path.join(os.homedir(), '.config', 'opencode');
    const newGlobalPath = Global.Path.config;

    try {
      const oldGlobalExists = await fs
        .stat(oldGlobalPath)
        .then(() => true)
        .catch(() => false);
      const newGlobalExists = await fs
        .stat(newGlobalPath)
        .then(() => true)
        .catch(() => false);

      if (oldGlobalExists && !newGlobalExists) {
        log.info(() => ({
          message: `Migrating global config from ${oldGlobalPath} to ${newGlobalPath}`,
        }));
        await copyDirectory(oldGlobalPath, newGlobalPath);
        log.info(() => ({
          message: `Successfully migrated global config to ${newGlobalPath}`,
        }));
      }
    } catch (error) {
      log.error(() => ({
        message: 'Failed to migrate global config:',
        error,
      }));
      // Don't throw - allow the app to continue
    }
  }

  /**
   * Recursively copy a directory and all its contents
   */
  async function copyDirectory(src: string, dest: string) {
    // Create destination directory
    await fs.mkdir(dest, { recursive: true });

    // Read all entries in source directory
    const entries = await fs.readdir(src, { withFileTypes: true });

    for (const entry of entries) {
      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);

      if (entry.isDirectory()) {
        // Recursively copy subdirectories
        await copyDirectory(srcPath, destPath);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        // Copy files
        await fs.copyFile(srcPath, destPath);
      }
    }
  }

  export const state = Instance.state(async () => {
    const auth = await Auth.all();
    let result = await global();

    // Override with custom config if provided
    if (config.config) {
      result = mergeDeep(result, await loadFile(config.config));
      log.debug(() => ({
        message: 'loaded custom config',
        path: config.config,
      }));
    }

    for (const file of ['opencode.jsonc', 'opencode.json']) {
      const found = await Filesystem.findUp(
        file,
        Instance.directory,
        Instance.worktree
      );
      for (const resolved of found.toReversed()) {
        result = mergeDeep(result, await loadFile(resolved));
      }
    }

    if (config.configContent) {
      result = mergeDeep(result, JSON.parse(config.configContent));
      log.debug(() => ({
        message:
          'loaded custom config from LINK_ASSISTANT_AGENT_CONFIG_CONTENT',
      }));
    }

    for (const [key, value] of Object.entries(auth)) {
      if (value.type === 'wellknown') {
        process.env[value.key] = value.token;
        const wellknown = (await verboseFetch(
          `${key}/.well-known/opencode`
        ).then((x) => x.json())) as any;
        result = mergeDeep(
          result,
          await load(JSON.stringify(wellknown.config ?? {}), process.cwd())
        );
      }
    }

    result.agent = result.agent || {};
    result.mode = result.mode || {};

    // Perform automatic migration from .opencode to .link-assistant-agent if needed
    await migrateConfigDirectories();

    // Find all config directories
    const foundDirs = await Array.fromAsync(
      Filesystem.up({
        targets: ['.link-assistant-agent', '.opencode'],
        start: Instance.directory,
        stop: Instance.worktree,
      })
    );

    // Check if any .link-assistant-agent directory exists
    const hasNewConfig = foundDirs.some((d) =>
      d.endsWith('.link-assistant-agent')
    );

    // Filter out .opencode directories if .link-assistant-agent exists
    const filteredDirs = foundDirs.filter((dir) => {
      // If .link-assistant-agent exists, exclude .opencode directories
      if (hasNewConfig && dir.endsWith('.opencode')) {
        log.debug(() => ({
          message:
            'Skipping .opencode directory (using .link-assistant-agent):',
          path: dir,
        }));
        return false;
      }
      return true;
    });

    const directories = [Global.Path.config, ...filteredDirs];

    if (config.configDir) {
      directories.push(config.configDir);
      log.debug(() => ({
        message: 'loading config from LINK_ASSISTANT_AGENT_CONFIG_DIR',
        path: config.configDir,
      }));
    }

    const promises: Promise<void>[] = [];
    for (const dir of directories) {
      await assertValid(dir);

      if (
        dir.endsWith('.link-assistant-agent') ||
        dir.endsWith('.opencode') ||
        dir === config.configDir
      ) {
        for (const file of ['opencode.jsonc', 'opencode.json']) {
          log.debug(() => ({
            message: `loading config from ${path.join(dir, file)}`,
          }));
          result = mergeDeep(result, await loadFile(path.join(dir, file)));
          // to satisy the type checker
          result.agent ??= {};
          result.mode ??= {};
        }
      }

      promises.push(installDependencies(dir));
      result.command = mergeDeep(result.command ?? {}, await loadCommand(dir));
      result.agent = mergeDeep(result.agent, await loadAgent(dir));
      result.agent = mergeDeep(result.agent, await loadMode(dir));
    }
    await Promise.allSettled(promises);

    // Migrate deprecated mode field to agent field
    for (const [name, mode] of Object.entries(result.mode)) {
      result.agent = mergeDeep(result.agent ?? {}, {
        [name]: {
          ...mode,
          mode: 'primary' as const,
        },
      });
    }

    // Permission system removed
    // Share/autoshare removed - no sharing support

    if (!result.username) result.username = os.userInfo().username;

    if (!result.keybinds) result.keybinds = Info.shape.keybinds.parse({});

    return {
      config: result,
      directories,
    };
  });

  const INVALID_DIRS = new Bun.Glob(
    `{${['agents', 'commands', 'tools'].join(',')}}/`
  );
  async function assertValid(dir: string) {
    const invalid = await Array.fromAsync(
      INVALID_DIRS.scan({
        onlyFiles: false,
        cwd: dir,
      })
    );
    for (const item of invalid) {
      throw new ConfigDirectoryTypoError({
        path: dir,
        dir: item,
        suggestion: item.substring(0, item.length - 1),
      });
    }
  }

  async function installDependencies(dir: string) {
    // Dependency installation removed - no plugin support
  }

  const COMMAND_GLOB = new Bun.Glob('command/**/*.md');
  async function loadCommand(dir: string) {
    const result: Record<string, Command> = {};
    for await (const item of COMMAND_GLOB.scan({
      absolute: true,
      followSymlinks: true,
      dot: true,
      cwd: dir,
    })) {
      const md = await ConfigMarkdown.parse(item);
      if (!md.data) continue;

      const name = (() => {
        const patterns = [
          '/.link-assistant-agent/command/',
          '/.opencode/command/',
          '/command/',
        ];
        const pattern = patterns.find((p) => item.includes(p));

        if (pattern) {
          const index = item.indexOf(pattern);
          return item.slice(index + pattern.length, -3);
        }
        return path.basename(item, '.md');
      })();

      const config = {
        name,
        ...md.data,
        template: md.content.trim(),
      };
      const parsed = Command.safeParse(config);
      if (parsed.success) {
        result[config.name] = parsed.data;
        continue;
      }
      throw new InvalidError({ path: item }, { cause: parsed.error });
    }
    return result;
  }

  const AGENT_GLOB = new Bun.Glob('agent/**/*.md');
  async function loadAgent(dir: string) {
    const result: Record<string, Agent> = {};

    for await (const item of AGENT_GLOB.scan({
      absolute: true,
      followSymlinks: true,
      dot: true,
      cwd: dir,
    })) {
      const md = await ConfigMarkdown.parse(item);
      if (!md.data) continue;

      // Extract relative path from agent folder for nested agents
      let agentName = path.basename(item, '.md');
      const agentFolderPath = item.includes('/.link-assistant-agent/agent/')
        ? item.split('/.link-assistant-agent/agent/')[1]
        : item.includes('/.opencode/agent/')
          ? item.split('/.opencode/agent/')[1]
          : item.includes('/agent/')
            ? item.split('/agent/')[1]
            : agentName + '.md';

      // If agent is in a subfolder, include folder path in name
      if (agentFolderPath.includes('/')) {
        const relativePath = agentFolderPath.replace('.md', '');
        const pathParts = relativePath.split('/');
        agentName =
          pathParts.slice(0, -1).join('/') +
          '/' +
          pathParts[pathParts.length - 1];
      }

      const config = {
        name: agentName,
        ...md.data,
        prompt: md.content.trim(),
      };
      const parsed = Agent.safeParse(config);
      if (parsed.success) {
        result[config.name] = parsed.data;
        continue;
      }
      throw new InvalidError({ path: item }, { cause: parsed.error });
    }
    return result;
  }

  const MODE_GLOB = new Bun.Glob('mode/*.md');
  async function loadMode(dir: string) {
    const result: Record<string, Agent> = {};
    for await (const item of MODE_GLOB.scan({
      absolute: true,
      followSymlinks: true,
      dot: true,
      cwd: dir,
    })) {
      const md = await ConfigMarkdown.parse(item);
      if (!md.data) continue;

      const config = {
        name: path.basename(item, '.md'),
        ...md.data,
        prompt: md.content.trim(),
      };
      const parsed = Agent.safeParse(config);
      if (parsed.success) {
        result[config.name] = {
          ...parsed.data,
          mode: 'primary' as const,
        };
        continue;
      }
    }
    return result;
  }

  export const McpLocal = z
    .object({
      type: z.literal('local').describe('Type of MCP server connection'),
      command: z
        .string()
        .array()
        .describe('Command and arguments to run the MCP server'),
      environment: z
        .record(z.string(), z.string())
        .optional()
        .describe('Environment variables to set when running the MCP server'),
      enabled: z
        .boolean()
        .optional()
        .describe('Enable or disable the MCP server on startup'),
      timeout: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'Timeout in ms for fetching tools from the MCP server. Defaults to 5000 (5 seconds) if not specified.'
        ),
      connect_timeout: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe(
          'Timeout in ms for starting the MCP server and completing the initialize handshake. Defaults to --mcp-connect-timeout / LINK_ASSISTANT_AGENT_MCP_CONNECT_TIMEOUT (30000). 0 disables the bound.'
        ),
      tool_call_timeout: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'Default timeout in ms for MCP tool execution. Defaults to 120000 (2 minutes) if not specified. Set per-tool overrides in tool_timeouts.'
        ),
      tool_timeouts: z
        .record(z.string(), z.number().int().positive())
        .optional()
        .describe(
          'Per-tool timeout overrides in ms. Keys are tool names (e.g., "browser_run_code": 300000 for 5 minutes).'
        ),
    })
    .strict()
    .meta({
      ref: 'McpLocalConfig',
    });

  export const McpRemote = z
    .object({
      type: z.literal('remote').describe('Type of MCP server connection'),
      url: z.string().describe('URL of the remote MCP server'),
      enabled: z
        .boolean()
        .optional()
        .describe('Enable or disable the MCP server on startup'),
      headers: z
        .record(z.string(), z.string())
        .optional()
        .describe('Headers to send with the request'),
      timeout: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'Timeout in ms for fetching tools from the MCP server. Defaults to 5000 (5 seconds) if not specified.'
        ),
      connect_timeout: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe(
          'Timeout in ms for starting the MCP server and completing the initialize handshake. Defaults to --mcp-connect-timeout / LINK_ASSISTANT_AGENT_MCP_CONNECT_TIMEOUT (30000). 0 disables the bound.'
        ),
      tool_call_timeout: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'Default timeout in ms for MCP tool execution. Defaults to 120000 (2 minutes) if not specified. Set per-tool overrides in tool_timeouts.'
        ),
      tool_timeouts: z
        .record(z.string(), z.number().int().positive())
        .optional()
        .describe(
          'Per-tool timeout overrides in ms. Keys are tool names (e.g., "browser_run_code": 300000 for 5 minutes).'
        ),
    })
    .strict()
    .meta({
      ref: 'McpRemoteConfig',
    });

  export const Mcp = z.discriminatedUnion('type', [McpLocal, McpRemote]);
  export type Mcp = z.infer<typeof Mcp>;

  export const Permission = z.enum(['ask', 'allow', 'deny']);
  export type Permission = z.infer<typeof Permission>;

  export const Command = z.object({
    template: z.string(),
    description: z.string().optional(),
    agent: z.string().optional(),
    model: z.string().optional(),
    subtask: z.boolean().optional(),
  });
  export type Command = z.infer<typeof Command>;

  export const Agent = z
    .object({
      model: z.string().optional(),
      temperature: z.number().optional(),
      top_p: z.number().optional(),
      prompt: z.string().optional(),
      tools: z.record(z.string(), z.boolean()).optional(),
      disable: z.boolean().optional(),
      description: z
        .string()
        .optional()
        .describe('Description of when to use the agent'),
      mode: z.enum(['subagent', 'primary', 'all']).optional(),
      color: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, 'Invalid hex color format')
        .optional()
        .describe('Hex color code for the agent (e.g., #FF5733)'),
      permission: z
        .object({
          edit: Permission.optional(),
          bash: z
            .union([Permission, z.record(z.string(), Permission)])
            .optional(),
          webfetch: Permission.optional(),
          doom_loop: Permission.optional(),
          external_directory: Permission.optional(),
        })
        .optional(),
    })
    .catchall(z.any())
    .meta({
      ref: 'AgentConfig',
    });
  export type Agent = z.infer<typeof Agent>;

  export const Keybinds = z
    .object({
      leader: z
        .string()
        .optional()
        .default('ctrl+x')
        .describe('Leader key for keybind combinations'),
      app_exit: z
        .string()
        .optional()
        .default('ctrl+c,ctrl+d,<leader>q')
        .describe('Exit the application'),
      editor_open: z
        .string()
        .optional()
        .default('<leader>e')
        .describe('Open external editor'),
      theme_list: z
        .string()
        .optional()
        .default('<leader>t')
        .describe('List available themes'),
      sidebar_toggle: z
        .string()
        .optional()
        .default('<leader>b')
        .describe('Toggle sidebar'),
      status_view: z
        .string()
        .optional()
        .default('<leader>s')
        .describe('View status'),
      session_export: z
        .string()
        .optional()
        .default('<leader>x')
        .describe('Export session to editor'),
      session_new: z
        .string()
        .optional()
        .default('<leader>n')
        .describe('Create a new session'),
      session_list: z
        .string()
        .optional()
        .default('<leader>l')
        .describe('List all sessions'),
      session_timeline: z
        .string()
        .optional()
        .default('<leader>g')
        .describe('Show session timeline'),
      session_interrupt: z
        .string()
        .optional()
        .default('escape')
        .describe('Interrupt current session'),
      session_compact: z
        .string()
        .optional()
        .default('<leader>c')
        .describe('Compact the session'),
      messages_page_up: z
        .string()
        .optional()
        .default('pageup')
        .describe('Scroll messages up by one page'),
      messages_page_down: z
        .string()
        .optional()
        .default('pagedown')
        .describe('Scroll messages down by one page'),
      messages_half_page_up: z
        .string()
        .optional()
        .default('ctrl+alt+u')
        .describe('Scroll messages up by half page'),
      messages_half_page_down: z
        .string()
        .optional()
        .default('ctrl+alt+d')
        .describe('Scroll messages down by half page'),
      messages_first: z
        .string()
        .optional()
        .default('ctrl+g,home')
        .describe('Navigate to first message'),
      messages_last: z
        .string()
        .optional()
        .default('ctrl+alt+g,end')
        .describe('Navigate to last message'),
      messages_copy: z
        .string()
        .optional()
        .default('<leader>y')
        .describe('Copy message'),
      messages_undo: z
        .string()
        .optional()
        .default('<leader>u')
        .describe('Undo message'),
      messages_redo: z
        .string()
        .optional()
        .default('<leader>r')
        .describe('Redo message'),
      messages_toggle_conceal: z
        .string()
        .optional()
        .default('<leader>h')
        .describe('Toggle code block concealment in messages'),
      model_list: z
        .string()
        .optional()
        .default('<leader>m')
        .describe('List available models'),
      model_cycle_recent: z
        .string()
        .optional()
        .default('f2')
        .describe('Next recently used model'),
      model_cycle_recent_reverse: z
        .string()
        .optional()
        .default('shift+f2')
        .describe('Previous recently used model'),
      command_list: z
        .string()
        .optional()
        .default('ctrl+p')
        .describe('List available commands'),
      agent_list: z
        .string()
        .optional()
        .default('<leader>a')
        .describe('List agents'),
      agent_cycle: z.string().optional().default('tab').describe('Next agent'),
      agent_cycle_reverse: z
        .string()
        .optional()
        .default('shift+tab')
        .describe('Previous agent'),
      input_clear: z
        .string()
        .optional()
        .default('ctrl+c')
        .describe('Clear input field'),
      input_forward_delete: z
        .string()
        .optional()
        .default('ctrl+d')
        .describe('Forward delete'),
      input_paste: z
        .string()
        .optional()
        .default('ctrl+v')
        .describe('Paste from clipboard'),
      input_submit: z
        .string()
        .optional()
        .default('return')
        .describe('Submit input'),
      input_newline: z
        .string()
        .optional()
        .default('shift+return,ctrl+j')
        .describe('Insert newline in input'),
      history_previous: z
        .string()
        .optional()
        .default('up')
        .describe('Previous history item'),
      history_next: z
        .string()
        .optional()
        .default('down')
        .describe('Next history item'),
      session_child_cycle: z
        .string()
        .optional()
        .default('ctrl+right')
        .describe('Next child session'),
      session_child_cycle_reverse: z
        .string()
        .optional()
        .default('ctrl+left')
        .describe('Previous child session'),
    })
    .strict()
    .meta({
      ref: 'KeybindsConfig',
    });

  export const TUI = z.object({
    scroll_speed: z
      .number()
      .min(0.001)
      .optional()
      .default(1)
      .describe('TUI scroll speed'),
    scroll_acceleration: z
      .object({
        enabled: z.boolean().describe('Enable scroll acceleration'),
      })
      .optional()
      .describe('Scroll acceleration settings'),
  });

  export const Layout = z.enum(['auto', 'stretch']).meta({
    ref: 'LayoutConfig',
  });
  export type Layout = z.infer<typeof Layout>;

  export const Info = z
    .object({
      $schema: z
        .string()
        .optional()
        .describe('JSON schema reference for configuration validation'),
      theme: z
        .string()
        .optional()
        .describe('Theme name to use for the interface'),
      keybinds: Keybinds.optional().describe('Custom keybind configurations'),
      tui: TUI.optional().describe('TUI specific settings'),
      command: z
        .record(z.string(), Command)
        .optional()
        .describe(
          'Command configuration, see https://opencode.ai/docs/commands'
        ),
      watcher: z
        .object({
          ignore: z.array(z.string()).optional(),
        })
        .optional(),
      snapshot: z.boolean().optional(),
      // share and autoshare fields removed - no sharing support
      autoupdate: z
        .boolean()
        .optional()
        .describe('Automatically update to the latest version'),
      disabled_providers: z
        .array(z.string())
        .optional()
        .describe('Disable providers that are loaded automatically'),
      model: z
        .string()
        .describe(
          'Model to use in the format of provider/model, eg anthropic/claude-2'
        )
        .optional(),
      small_model: z
        .string()
        .describe(
          'Small model to use for tasks like title generation in the format of provider/model'
        )
        .optional(),
      username: z
        .string()
        .optional()
        .describe(
          'Custom username to display in conversations instead of system username'
        ),
      mode: z
        .object({
          build: Agent.optional(),
          plan: Agent.optional(),
        })
        .catchall(Agent)
        .optional()
        .describe('@deprecated Use `agent` field instead.'),
      agent: z
        .object({
          plan: Agent.optional(),
          build: Agent.optional(),
          general: Agent.optional(),
        })
        .catchall(Agent)
        .optional()
        .describe('Agent configuration, see https://opencode.ai/docs/agent'),
      provider: z
        .record(
          z.string(),
          ModelsDev.Provider.partial()
            .extend({
              models: z
                .record(
                  z.string(),
                  ModelsDev.Model.partial().extend({
                    // `context: null` states that the model has no context
                    // window to run out of, which turns off compaction and
                    // session summarization for it (#307). `output` is
                    // optional here so `{ "context": null }` alone is a valid
                    // override.
                    limit: z
                      .object({
                        context: z.number().nullable().optional(),
                        output: z.number().optional(),
                      })
                      .optional(),
                  })
                )
                .optional(),
              options: z
                .object({
                  apiKey: z.string().optional(),
                  baseURL: z.string().optional(),
                  sendSessionId: z
                    .boolean()
                    .optional()
                    .describe(
                      'Send the native Agent session ID in the x-opencode-session-id header on conversation turns. Defaults to false.'
                    ),
                  enterpriseUrl: z
                    .string()
                    .optional()
                    .describe(
                      'GitHub Enterprise URL for copilot authentication'
                    ),
                  timeout: z
                    .union([
                      z
                        .number()
                        .int()
                        .positive()
                        .describe(
                          'Timeout in milliseconds for requests to this provider. Default is 300000 (5 minutes). Set to false to disable timeout.'
                        ),
                      z
                        .literal(false)
                        .describe(
                          'Disable timeout for this provider entirely.'
                        ),
                    ])
                    .optional()
                    .describe(
                      'Timeout in milliseconds for requests to this provider. Default is 300000 (5 minutes). Set to false to disable timeout.'
                    ),
                })
                .catchall(z.any())
                .optional(),
            })
            .strict()
        )
        .optional()
        .describe('Custom provider configurations and model overrides'),
      mcp: z
        .record(z.string(), Mcp)
        .optional()
        .describe('MCP (Model Context Protocol) server configurations'),
      mcp_defaults: z
        .object({
          tool_call_timeout: z
            .number()
            .int()
            .positive()
            .optional()
            .describe(
              'Global default timeout in ms for MCP tool execution. Defaults to 120000 (2 minutes). Can be overridden per-server or per-tool.'
            ),
          max_tool_call_timeout: z
            .number()
            .int()
            .positive()
            .optional()
            .describe(
              'Maximum allowed timeout in ms for MCP tool execution. Defaults to 600000 (10 minutes). Tool timeouts will be capped at this value.'
            ),
        })
        .optional()
        .describe(
          'Global default settings for MCP tool call timeouts. Can be overridden at the server level.'
        ),
      formatter: z
        .union([
          z.literal(false),
          z.record(
            z.string(),
            z.object({
              disabled: z.boolean().optional(),
              command: z.array(z.string()).optional(),
              environment: z.record(z.string(), z.string()).optional(),
              extensions: z.array(z.string()).optional(),
            })
          ),
        ])
        .optional(),
      instructions: z
        .array(z.string())
        .optional()
        .describe('Additional instruction files or patterns to include'),
      layout: Layout.optional().describe(
        '@deprecated Always uses stretch layout.'
      ),
      permission: z
        .object({
          edit: Permission.optional(),
          bash: z
            .union([Permission, z.record(z.string(), Permission)])
            .optional(),
          webfetch: Permission.optional(),
          doom_loop: Permission.optional(),
          external_directory: Permission.optional(),
        })
        .optional(),
      tools: z.record(z.string(), z.boolean()).optional(),
      experimental: z
        .object({
          hook: z
            .object({
              file_edited: z
                .record(
                  z.string(),
                  z
                    .object({
                      command: z.string().array(),
                      environment: z.record(z.string(), z.string()).optional(),
                    })
                    .array()
                )
                .optional(),
              session_completed: z
                .object({
                  command: z.string().array(),
                  environment: z.record(z.string(), z.string()).optional(),
                })
                .array()
                .optional(),
            })
            .optional(),
          chatMaxRetries: z
            .number()
            .optional()
            .describe('Number of retries for chat completions on failure'),
          disable_paste_summary: z.boolean().optional(),
          batch_tool: z.boolean().optional().describe('Enable the batch tool'),
        })
        .optional(),
    })
    .strict()
    .meta({
      ref: 'Config',
    });

  export type Info = z.output<typeof Info>;

  export const global = lazy(async () => {
    let result: Info = pipe(
      {},
      mergeDeep(await loadFile(path.join(Global.Path.config, 'config.json'))),
      mergeDeep(await loadFile(path.join(Global.Path.config, 'opencode.json'))),
      mergeDeep(await loadFile(path.join(Global.Path.config, 'opencode.jsonc')))
    );

    await import(path.join(Global.Path.config, 'config'), {
      with: {
        type: 'toml',
      },
    })
      .then(async (mod) => {
        const { provider, model, ...rest } = mod.default;
        if (provider && model) result.model = `${provider}/${model}`;
        result['$schema'] = 'https://opencode.ai/config.json';
        result = mergeDeep(result, rest);
        await Bun.write(
          path.join(Global.Path.config, 'config.json'),
          JSON.stringify(result, null, 2)
        );
        await fs.unlink(path.join(Global.Path.config, 'config'));
      })
      .catch(() => {});

    return result;
  });

  async function loadFile(filepath: string): Promise<Info> {
    log.info(() => ({ message: 'loading', path: filepath }));
    let text = await Bun.file(filepath)
      .text()
      .catch((err) => {
        if (err.code === 'ENOENT') return;
        throw new JsonError({ path: filepath }, { cause: err });
      });
    if (!text) return {};
    return load(text, filepath);
  }

  async function load(text: string, configFilepath: string) {
    text = text.replace(/\{env:([^}]+)\}/g, (_, varName) => {
      return process.env[varName] || '';
    });

    const fileMatches = text.match(/\{file:[^}]+\}/g);
    if (fileMatches) {
      const configDir = path.dirname(configFilepath);
      const lines = text.split('\n');

      for (const match of fileMatches) {
        const lineIndex = lines.findIndex((line) => line.includes(match));
        if (lineIndex !== -1 && lines[lineIndex].trim().startsWith('//')) {
          continue; // Skip if line is commented
        }
        let filePath = match.replace(/^\{file:/, '').replace(/\}$/, '');
        if (filePath.startsWith('~/')) {
          filePath = path.join(os.homedir(), filePath.slice(2));
        }
        const resolvedPath = path.isAbsolute(filePath)
          ? filePath
          : path.resolve(configDir, filePath);
        const fileContent = (
          await Bun.file(resolvedPath)
            .text()
            .catch((error) => {
              const errMsg = `bad file reference: "${match}"`;
              if (error.code === 'ENOENT') {
                throw new InvalidError(
                  {
                    path: configFilepath,
                    message: errMsg + ` ${resolvedPath} does not exist`,
                  },
                  { cause: error }
                );
              }
              throw new InvalidError(
                { path: configFilepath, message: errMsg },
                { cause: error }
              );
            })
        ).trim();
        // escape newlines/quotes, strip outer quotes
        text = text.replace(match, JSON.stringify(fileContent).slice(1, -1));
      }
    }

    const errors: JsoncParseError[] = [];
    const data = parseJsonc(text, errors, { allowTrailingComma: true });
    if (errors.length) {
      const lines = text.split('\n');
      const errorDetails = errors
        .map((e) => {
          const beforeOffset = text.substring(0, e.offset).split('\n');
          const line = beforeOffset.length;
          const column = beforeOffset[beforeOffset.length - 1].length + 1;
          const problemLine = lines[line - 1];

          const error = `${printParseErrorCode(e.error)} at line ${line}, column ${column}`;
          if (!problemLine) return error;

          return `${error}\n   Line ${line}: ${problemLine}\n${''.padStart(column + 9)}^`;
        })
        .join('\n');

      throw new JsonError({
        path: configFilepath,
        message: `\n--- JSONC Input ---\n${text}\n--- Errors ---\n${errorDetails}\n--- End ---`,
      });
    }

    const parsed = Info.safeParse(data);
    if (parsed.success) {
      if (!parsed.data.$schema) {
        parsed.data.$schema = 'https://opencode.ai/config.json';
        await Bun.write(configFilepath, JSON.stringify(parsed.data, null, 2));
      }
      const data = parsed.data;
      return data;
    }

    throw new InvalidError({
      path: configFilepath,
      issues: parsed.error.issues,
    });
  }
  export const JsonError = NamedError.create(
    'ConfigJsonError',
    z.object({
      path: z.string(),
      message: z.string().optional(),
    })
  );

  export const ConfigDirectoryTypoError = NamedError.create(
    'ConfigDirectoryTypoError',
    z.object({
      path: z.string(),
      dir: z.string(),
      suggestion: z.string(),
    })
  );

  export const InvalidError = NamedError.create(
    'ConfigInvalidError',
    z.object({
      path: z.string(),
      issues: z.custom<z.core.$ZodIssue[]>().optional(),
      message: z.string().optional(),
    })
  );

  export async function get() {
    return state().then((x) => x.config);
  }

  export async function update(config: Info) {
    const filepath = path.join(Instance.directory, 'config.json');
    const existing = await loadFile(filepath);
    await Bun.write(
      filepath,
      JSON.stringify(mergeDeep(existing, config), null, 2)
    );
    await Instance.dispose();
  }

  export async function directories() {
    return state().then((x) => x.directories);
  }
}
