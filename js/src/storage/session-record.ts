import { z } from 'zod';
import { Identifier } from '../id/id';
import {
  formatDuplets,
  parseDuplets,
  readValue,
  writeValue,
  type Duplets,
  type Value,
} from '../lino/duplets';

const schema = 'agent.session-record.v1';
const taskResult = z.object({
  state: z.object({
    metadata: z.object({ sessionId: Identifier.schema('session') }),
  }),
});

export function partSessionReferences(
  part: { type?: unknown; tool?: unknown },
  explicit?: string[]
) {
  if (part.type !== 'tool' || part.tool !== 'task') return explicit;
  const task = taskResult.safeParse(part);
  if (!task.success) return explicit;
  return [
    ...new Set([...(explicit ?? []), task.data.state.metadata.sessionId]),
  ];
}

const containers = {
  session: 'projectID',
  message: 'sessionID',
  part: 'messageID',
} as const;

export type SessionRecordKind = keyof typeof containers;

export function isSessionRecordKind(kind: string): kind is SessionRecordKind {
  return Object.hasOwn(containers, kind);
}

export function encodeSessionRecord(
  kind: SessionRecordKind,
  id: string,
  container: string,
  order: string,
  content: unknown
) {
  // Match the existing JSON store's handling of undefined, toJSON and NaN.
  const {
    id: _id,
    [containers[kind]]: _container,
    ...fields
  } = JSON.parse(JSON.stringify(content));
  const links: Duplets = new Map([
    [`${id}.order`, ['agent.order', order]],
    [id, [`agent.${kind}`, container]],
    [`${id}.record`, [schema, id]],
    [`${id}.order-link`, [id, `${id}.order`]],
    [`${id}.payload`, [id, `${id}.fields`]],
  ]);

  for (const [field, predicate] of [
    [
      'parentID',
      kind === 'session' ? 'agent.parent-session' : 'agent.parent-message',
    ],
    ['sessionID', 'agent.owning-session'],
  ]) {
    if (typeof fields[field] !== 'string') continue;
    links.set(`${id}.${field}`, [predicate, fields[field]]);
    links.set(`${id}.${field}-link`, [id, `${id}.${field}`]);
    delete fields[field];
  }
  const references =
    kind === 'part'
      ? partSessionReferences(
          fields,
          Array.isArray(fields.sessionRefs) ? fields.sessionRefs : undefined
        )
      : undefined;
  if (references) {
    links.set(`${id}.sessionRefs`, [
      'agent.session-references',
      String(references.length),
    ]);
    for (const [index, target] of references.entries()) {
      links.set(`${id}.sessionRefs.${index}`, [
        id,
        `${id}.sessionRef.${index}`,
      ]);
      links.set(`${id}.sessionRef.${index}`, [
        'agent.references-session',
        target,
      ]);
    }
    delete fields.sessionRefs;
  }
  writeValue(links, `${id}.fields`, fields);
  return formatDuplets(links);
}

export function decodeSessionRecord<T>(
  notation: string,
  kind: SessionRecordKind,
  id: string,
  container: string
): { order: string; content: T } {
  const links = parseDuplets(notation);
  function target(name: string, predicate: string) {
    const link = links.get(name);
    if (link?.[0] !== predicate)
      throw new Error(`Invalid record link: ${name}`);
    return link[1];
  }
  if (
    target(`${id}.record`, schema) !== id ||
    target(id, `agent.${kind}`) !== container
  )
    throw new Error(`Record identity does not match storage key: ${id}`);

  const fields = readValue(links, `${id}.fields`) as Record<string, Value>;
  for (const [field, predicate] of [
    [
      'parentID',
      kind === 'session' ? 'agent.parent-session' : 'agent.parent-message',
    ],
    ['sessionID', 'agent.owning-session'],
  ]) {
    const name = `${id}.${field}`;
    if (links.has(name)) fields[field] = target(name, predicate);
  }
  if (links.has(`${id}.sessionRefs`)) {
    const count = Number(
      target(`${id}.sessionRefs`, 'agent.session-references')
    );
    if (!Number.isSafeInteger(count) || count < 0 || count > links.size)
      throw new Error(`Invalid session reference count: ${id}`);
    fields.sessionRefs = Array.from({ length: count }, (_, index) =>
      target(
        target(`${id}.sessionRefs.${index}`, id),
        'agent.references-session'
      )
    );
  }
  return {
    order: target(`${id}.order`, 'agent.order'),
    content: { ...fields, id, [containers[kind]]: container } as T,
  };
}

export function sessionRecordOrder(id: string, notation: string) {
  const link = parseDuplets(notation).get(`${id}.order`);
  if (link?.[0] === 'agent.order') return link[1];
}
