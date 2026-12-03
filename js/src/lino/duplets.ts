import { escapeReference, Parser } from 'links-notation';

export type Duplet = readonly [source: string, target: string];
export type Duplets = Map<string, Duplet>;

export function formatDuplets(links: Duplets): string {
  return Array.from(
    links,
    ([id, [source, target]]) =>
      `${escapeReference(id)}: ${escapeReference(source)} ${escapeReference(target)}\n`
  ).join('');
}

export function parseDuplets(notation: string): Duplets {
  const links: Duplets = new Map();
  for (const { id, values } of new Parser().parse(notation)) {
    const [source, target] = values;
    if (
      id === null ||
      links.has(id) ||
      values.length !== 2 ||
      source.id === null ||
      target.id === null ||
      source.values.length ||
      target.values.length
    )
      throw new Error(`Invalid or duplicate duplet: ${id}`);
    links.set(id, [source.id, target.id]);
  }
  return links;
}

export type Value =
  null | boolean | number | string | Value[] | { [key: string]: Value };

// Container links address an ordered chain of entries. Object entries carry a
// key and array entries address the value directly. Scalars have typed atoms.
export function writeValue(links: Duplets, root: string, value: Value) {
  let index = 0;
  const allocate = () => `${root}.${++index}`;

  function write(id: string, value: Value) {
    if (value === null || typeof value !== 'object') {
      links.set(id, [
        `agent.value.${value === null ? 'null' : typeof value}`,
        JSON.stringify(value),
      ]);
      return;
    }
    const array = Array.isArray(value);
    const entries = Object.entries(value);
    let next = 'agent.end';
    for (const [key, child] of entries.reverse()) {
      const childID = allocate();
      write(childID, child);
      const entryID = allocate();
      if (array) {
        links.set(entryID, [childID, next]);
      } else {
        const propertyID = allocate();
        links.set(propertyID, [JSON.stringify(key), childID]);
        links.set(entryID, [propertyID, next]);
      }
      next = entryID;
    }
    links.set(id, [array ? 'agent.value.array' : 'agent.value.object', next]);
  }

  write(root, value);
}

export function readValue(links: Duplets, root: string): Value {
  // Payloads are JSON values. Record edges outside the payload can be cyclic.
  const visiting = new Set<string>();
  function requireLink(id: string): Duplet {
    const link = links.get(id);
    if (!link || visiting.has(id)) throw new Error(`Invalid value link: ${id}`);
    return link;
  }

  function read(id: string): Value {
    const [type, target] = requireLink(id);
    if (type !== 'agent.value.object' && type !== 'agent.value.array') {
      const value = JSON.parse(target);
      if (
        type !== `agent.value.${value === null ? 'null' : typeof value}` ||
        (value !== null && typeof value === 'object')
      )
        throw new Error(`Invalid scalar link: ${id}`);
      return value;
    }

    visiting.add(id);
    const seen = new Set<string>();
    const array = type === 'agent.value.array';
    const items: Value[] = [];
    const properties: [string, Value][] = [];
    for (let entry = target; entry !== 'agent.end';) {
      if (seen.has(entry)) throw new Error(`Cyclic value entries: ${id}`);
      seen.add(entry);
      const [property, next] = requireLink(entry);
      if (array) {
        items.push(read(property));
      } else {
        const [key, child] = requireLink(property);
        const name = JSON.parse(key);
        if (typeof name !== 'string')
          throw new Error(`Invalid property: ${property}`);
        properties.push([name, read(child)]);
      }
      entry = next;
    }
    visiting.delete(id);
    return array ? items : Object.fromEntries(properties);
  }

  return read(root);
}
