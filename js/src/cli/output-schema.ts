import { readFile } from 'node:fs/promises';
import { decode } from 'lino-objects-codec';
import {
  compileOutputSchema,
  StructuredOutputSpec,
} from '../session/structured-output';

export async function readOutputSchema(
  json: string | undefined,
  lino: string | undefined
) {
  if (json !== undefined && lino !== undefined) {
    throw new Error('Use either --json-schema or --lino-schema for each run.');
  }
  const input = json ?? lino;
  if (input === undefined) return;
  const format = json === undefined ? 'lino' : 'json';
  const option = format === 'json' ? '--json-schema' : '--lino-schema';
  const parse = (source: string) =>
    format === 'json' ? JSON.parse(source) : decode({ notation: source });
  try {
    // JSON literals and multiline Links Notation are unambiguous. For a single
    // line, try a path first unless it starts with JSON object syntax.
    const inline =
      input.trimStart().startsWith('{') ||
      /[\r\n]/.test(input) ||
      (format === 'json' && /^(?:true|false)$/.test(input.trim()));
    const source = inline
      ? input
      : await readFile(input, 'utf8').catch((error) => {
          if (
            format === 'lino' &&
            input.trimStart().startsWith('(') &&
            ['ENOENT', 'ENAMETOOLONG', 'ENOTDIR'].includes(error.code)
          )
            return input;
          throw error;
        });
    const spec = StructuredOutputSpec.parse({
      schema: parse(source.replace(/^\uFEFF/, '')),
      format,
    });
    compileOutputSchema(spec.schema);
    return spec;
  } catch (error) {
    throw new Error(
      `Invalid ${option}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}
