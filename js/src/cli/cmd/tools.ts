import { buildToolCatalogue } from '../../tool/catalogue';
import { cmd } from './cmd';

export const ToolsCommand = cmd({
  command: 'tools',
  describe: 'Export the built-in tool catalogue as Links Notation',
  handler: async () => {
    process.stdout.write(await buildToolCatalogue());
  },
});
