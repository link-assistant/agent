import { selectTools, capabilities, type ToolPreset } from './presets';
import z from 'zod';
import {
  formatDuplets,
  writeValue,
  type Duplets,
  type Value,
} from '../lino/duplets';
import { ToolRegistry } from './registry';
import { MultiEditTool } from './multiedit';
import { PatchTool } from './patch';
import { TaskParameters, TaskTool } from './task';
import bashPrompt from './bash.txt';
import patchPrompt from './patch.txt';
import taskPrompt from './task.txt';
import todoReadPrompt from './todoread.txt';
import webSearchPrompt from './websearch.txt';

const promptTemplates: Record<string, string> = {
  bash: bashPrompt,
  patch: patchPrompt,
  task: taskPrompt,
  todoread: todoReadPrompt,
  websearch: webSearchPrompt,
};

export async function buildToolCatalogue(preset: ToolPreset = 'current') {
  const links: Duplets = new Map([
    ['agent.tools', ['agent.tool-catalogue', 'agent.tool-catalogue.v1']],
  ]);
  const tools =
    preset === 'current'
      ? [...ToolRegistry.builtins(), MultiEditTool, PatchTool]
      : selectTools(preset, ToolRegistry.builtins());

  for (const tool of tools) {
    // The task schema is static. Its live description expands a project-local
    // list of agents, which belongs to the running instance.
    const definition =
      tool.id === TaskTool.id
        ? { description: taskPrompt, parameters: TaskParameters }
        : await tool.init();

    const id = `agent.tool.${tool.id}`;
    links.set(id, ['agent.tool', tool.id]);
    links.set(`${id}.member`, ['agent.tools', id]);
    links.set(`${id}.availability`, [
      'agent.tool-availability',
      tool === MultiEditTool || tool === PatchTool || tool.id === 'invalid'
        ? 'agent.tool.internal'
        : 'agent.tool.registered',
    ]);
    if (
      ToolRegistry.READ_ONLY_DENIED_TOOLS.some(
        (denied) => denied === (capabilities[tool.id] ?? tool.id)
      )
    ) {
      links.set(`${id}.read-only`, ['agent.tool-read-only', 'agent.denied']);
    }
    links.set(`${id}.prompt-link`, [id, `${id}.prompt`]);
    links.set(`${id}.parameters-link`, [id, `${id}.parameters`]);
    const prompt =
      preset === 'pi'
        ? definition.description
        : (promptTemplates[tool.id] ?? definition.description);
    // Keep the published catalogue reproducible when Git checks out CRLF.
    writeValue(links, `${id}.prompt`, prompt.replaceAll('\r\n', '\n'));
    // The canonical schema describes inputs before provider-specific transforms.
    writeValue(
      links,
      `${id}.parameters`,
      z.toJSONSchema(definition.parameters) as Value
    );
  }
  return formatDuplets(links);
}
