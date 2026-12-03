import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { Parser } from 'links-notation';

const notation = readFileSync(
  new URL('./shared-options.lino', import.meta.url),
  'utf8'
);
const links = new Map(
  new Parser()
    .parse(notation)
    .map(({ id, values }) => [id, values.map(({ id }) => id)])
);

/**
 * Returns the shared yargs definition for use with lino-arguments. Product
 * aliases, descriptions, environment variable names and dynamic defaults can
 * be added by the caller.
 */
export function sharedOption(name) {
  const id = `config.option.${name}`;
  const link = links.get(id);
  if (link?.[0] !== 'config.option') {
    throw new Error(`Unknown shared CLI option: ${name}`);
  }

  const alias = links.get(`config.${name}.alias`)?.[1];
  const options = alias ? { alias } : {};
  if (link[1] === 'config.string') {
    return { ...options, type: /** @type {const} */ ('string') };
  }

  const [type, fallback] = links.get(link[1]) ?? [];
  if (type !== 'boolean' || !['true', 'false'].includes(fallback)) {
    throw new Error(`Invalid shared CLI option type: ${name}`);
  }
  return {
    ...options,
    type: /** @type {const} */ ('boolean'),
    default: fallback === 'true',
  };
}
