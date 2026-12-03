import { APICallError, jsonSchema, Output, tool, type LanguageModel } from 'ai';
import Ajv, { type ValidateFunction } from 'ajv';
import Ajv2019 from 'ajv/dist/2019.js';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { encode } from 'lino-objects-codec';
import z from 'zod';
import { NamedError } from '../util/error';

export const StructuredOutputSpec = z.object({
  schema: z.union([z.record(z.string(), z.json()), z.boolean()]),
  format: z.enum(['json', 'lino']),
});
export type StructuredOutputSpec = z.infer<typeof StructuredOutputSpec>;
export type StructuredValue = z.infer<ReturnType<typeof z.json>>;
type Schema = StructuredOutputSpec['schema'];

export const StructuredOutputError = NamedError.create(
  'StructuredOutputError',
  z.object({ message: z.string() })
);

export function compileOutputSchema(schema: Schema) {
  const dialect = typeof schema === 'object' ? schema.$schema : undefined;
  const options = {
    strict: false,
    ownProperties: true,
    logger: false,
  } as const;
  const validator =
    typeof dialect === 'string' && dialect.includes('/draft/2020-12/')
      ? new Ajv2020(options)
      : typeof dialect === 'string' && dialect.includes('/draft/2019-09/')
        ? new Ajv2019(options)
        : new Ajv(options);
  addFormats(validator);
  const validate = validator.compile<StructuredValue>(schema);
  if ('$async' in validate && validate.$async) {
    throw new Error('Output schemas must use synchronous validation.');
  }
  return validate;
}

// Function parameters and some native formats require a top-level object.
// When wrapping another shape, keep fragment references in its schema resource
// relative to that resource's new location.
function envelopeSchema(schema: Schema) {
  const embedded = structuredClone(schema);
  function rebase(node: unknown, root = false) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    const object = node as Record<string, unknown>;
    if (typeof object.$id === 'string') return;
    if (root) delete object.$schema;
    if (typeof object.$ref === 'string') {
      if (object.$ref === '#') object.$ref = '#/properties/value';
      else if (object.$ref.startsWith('#/'))
        object.$ref = '#/properties/value' + object.$ref.slice(1);
    }
    for (const key of [
      'properties',
      'patternProperties',
      'definitions',
      '$defs',
      'dependencies',
      'dependentSchemas',
    ]) {
      const entries = object[key];
      if (entries && typeof entries === 'object') {
        Object.values(entries).forEach((value) => rebase(value));
      }
    }
    for (const key of [
      'allOf',
      'anyOf',
      'oneOf',
      'prefixItems',
      'items',
      'additionalItems',
      'additionalProperties',
      'unevaluatedItems',
      'unevaluatedProperties',
      'contains',
      'propertyNames',
      'not',
      'if',
      'then',
      'else',
      'contentSchema',
    ]) {
      const value = object[key];
      if (Array.isArray(value)) value.forEach((item) => rebase(item));
      else rebase(value);
    }
  }
  rebase(embedded, true);
  return {
    ...(typeof schema === 'object' && typeof schema.$schema === 'string'
      ? { $schema: schema.$schema }
      : {}),
    type: 'object',
    properties: { value: embedded },
    required: ['value'],
    additionalProperties: false,
  };
}

export function supportsNativeOutput(model: {
  language: LanguageModel;
  npm?: string;
  info?: { structured_output?: boolean };
}) {
  if (model.info?.structured_output === false) return false;
  if (
    typeof model.language === 'object' &&
    'supportsStructuredOutputs' in model.language &&
    typeof model.language.supportsStructuredOutputs === 'boolean'
  )
    return model.language.supportsStructuredOutputs;
  return (
    model.info?.structured_output ??
    [
      '@ai-sdk/openai',
      '@ai-sdk/azure',
      '@ai-sdk/google',
      '@ai-sdk/google-vertex',
    ].includes(model.npm ?? '')
  );
}

export function nativeOutputRejected(error: unknown) {
  return (
    APICallError.isInstance(error) &&
    [400, 422, 501].includes(error.statusCode ?? 0) &&
    /response[_ ]format|json[_ ]schema|output[_ ](?:format|schema|config)|structured outputs?/i.test(
      `${error.message}\n${error.responseBody ?? ''}`
    )
  );
}

export const outputToolName = 'structured_output';

export function structuredOutputStep(
  spec: StructuredOutputSpec,
  mode: 'native' | 'tool'
) {
  const validate = compileOutputSchema(spec.schema);
  const wrapped =
    typeof spec.schema !== 'object' || spec.schema.type !== 'object';
  const schema = wrapped ? envelopeSchema(spec.schema) : spec.schema;
  const inputSchema = jsonSchema(schema as Parameters<typeof jsonSchema>[0]);
  return {
    mode,
    request:
      mode === 'native'
        ? {
            output: Output.object({
              name: outputToolName,
              schema: inputSchema,
            }),
          }
        : {
            tools: {
              [outputToolName]: tool({
                description:
                  'Submit the final answer in the required structured format.',
                inputSchema,
              }),
            },
            activeTools: [outputToolName],
            toolChoice: { type: 'tool' as const, toolName: outputToolName },
          },
    read(value: {
      text: string;
      finishReason: string;
      toolCalls: { toolName: string; input: unknown; invalid?: boolean }[];
    }) {
      let candidate: unknown;
      if (mode === 'tool') {
        const [call] = value.toolCalls;
        if (
          !['tool-calls', 'stop', 'unknown', 'other'].includes(
            value.finishReason
          ) ||
          value.toolCalls.length !== 1 ||
          call.toolName !== outputToolName ||
          call.invalid
        ) {
          throw invalidOutput(
            'expected one complete structured_output tool call'
          );
        }
        candidate = call.input;
      } else {
        if (
          value.toolCalls.length > 0 ||
          !['stop', 'unknown', 'other'].includes(value.finishReason)
        ) {
          throw invalidOutput(
            `provider finished with reason "${value.finishReason}"`
          );
        }
        try {
          candidate = JSON.parse(value.text);
        } catch {
          throw invalidOutput('expected a complete JSON value');
        }
      }
      if (wrapped) {
        if (
          typeof candidate !== 'object' ||
          candidate === null ||
          Array.isArray(candidate) ||
          !Object.hasOwn(candidate, 'value') ||
          Object.keys(candidate).length !== 1
        ) {
          throw invalidOutput(
            'expected a single value field in the provider response'
          );
        }
        candidate = (candidate as { value: unknown }).value;
      }
      if (!validate(candidate)) throw schemaMismatch(validate);
      return {
        output: candidate,
        ...(spec.format === 'lino'
          ? { lino: encode({ obj: candidate }) as string }
          : {}),
      };
    },
  };
}

function invalidOutput(message: string) {
  return new StructuredOutputError({
    message: `Invalid structured output: ${message}.`,
  });
}

function schemaMismatch(validate: ValidateFunction) {
  const error = validate.errors?.[0];
  return invalidOutput(
    `schema validation failed${error ? ` at ${error.instancePath || '/'}: ${error.message}` : ''}`
  );
}
