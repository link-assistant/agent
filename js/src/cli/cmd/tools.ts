import { config } from '../../config/config';
import { presetNames } from '../../tool/presets';
import { buildToolCatalogue } from '../../tool/catalogue';
import { cmd } from './cmd';

export const ToolsCommand = cmd({
  command: 'tools',
  describe: 'Export the built-in tool catalogue as Links Notation',
  builder: (yargs) =>
    yargs.option('tool-preset', {
      choices: presetNames,
    }),
  handler: async (argv) => {
    process.stdout.write(
      await buildToolCatalogue(argv.toolPreset ?? config.toolPreset)
    );
  },
});
