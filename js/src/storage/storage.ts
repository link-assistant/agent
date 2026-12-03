import { Log } from '../util/log';
import path from 'path';
import fs from 'fs/promises';
import { Global } from '../global';
import { lazy } from '../util/lazy';
import { Lock } from '../util/lock';
import { $ } from 'bun';
import { NamedError } from '../util/error';
import z from 'zod';
import { randomUUID } from 'node:crypto';
import { linoCacheRoot } from '../lino/cache-root';
import {
  decodeSessionRecord,
  encodeSessionRecord,
  isSessionRecordKind,
  sessionRecordOrder,
} from './session-record';

export namespace Storage {
  const log = Log.create({ service: 'storage' });

  type Migration = (dir: string) => Promise<void>;

  export const NotFoundError = NamedError.create(
    'NotFoundError',
    z.object({
      message: z.string(),
    })
  );

  const graphDir = path.join(linoCacheRoot, 'sessions');
  const storageSeparator = process.platform === 'win32' ? /[\\/]/ : '/';

  const MIGRATIONS: Migration[] = [
    async (dir) => {
      // Sanitize path: strip null bytes that may appear in Bun runtime path operations (#239)
      const project = path.resolve(dir, '../project').replace(/\0/g, '');
      if (
        !(await fs
          .stat(project)
          .then((s) => s.isDirectory())
          .catch(() => false))
      )
        return;
      for await (const projectDir of new Bun.Glob('*').scan({
        cwd: project,
        onlyFiles: false,
      })) {
        log.info(() => ({ message: 'migrating project', projectDir }));
        let projectID = projectDir;
        const fullProjectDir = path.join(project, projectDir);
        let worktree = '/';

        if (projectID !== 'global') {
          for await (const msgFile of new Bun.Glob(
            'storage/session/message/*/*.json'
          ).scan({
            cwd: path.join(project, projectDir),
            absolute: true,
          })) {
            const json = await Bun.file(msgFile).json();
            worktree = json.path?.root;
            if (worktree) break;
          }
          if (!worktree) continue;
          if (
            !(await fs
              .stat(worktree)
              .then((s) => s.isDirectory())
              .catch(() => false))
          )
            continue;
          const [id] = await $`git rev-list --max-parents=0 --all`
            .quiet()
            .nothrow()
            .cwd(worktree)
            .text()
            .then((x) =>
              x
                .split('\n')
                .filter(Boolean)
                .map((x) => x.trim())
                .toSorted()
            );
          if (!id) continue;
          projectID = id;

          await Bun.write(
            path.join(dir, 'project', projectID + '.json'),
            JSON.stringify({
              id,
              vcs: 'git',
              worktree,
              time: {
                created: Date.now(),
                initialized: Date.now(),
              },
            })
          );

          log.info(() => ({
            message: 'migrating sessions for project',
            projectID,
          }));
          for await (const sessionFile of new Bun.Glob(
            'storage/session/info/*.json'
          ).scan({
            cwd: fullProjectDir,
            absolute: true,
          })) {
            const dest = path.join(
              dir,
              'session',
              projectID,
              path.basename(sessionFile)
            );
            log.info(() => ({ message: 'copying', sessionFile, dest }));
            const session = await Bun.file(sessionFile).json();
            await Bun.write(dest, JSON.stringify(session));
            log.info(() => ({
              message: 'migrating messages for session',
              sessionID: session.id,
            }));
            for await (const msgFile of new Bun.Glob(
              `storage/session/message/${session.id}/*.json`
            ).scan({
              cwd: fullProjectDir,
              absolute: true,
            })) {
              const dest = path.join(
                dir,
                'message',
                session.id,
                path.basename(msgFile)
              );
              log.info(() => ({ message: 'copying', msgFile, dest }));
              const message = await Bun.file(msgFile).json();
              await Bun.write(dest, JSON.stringify(message));

              log.info(() => ({
                message: 'migrating parts for message',
                messageID: message.id,
              }));
              for await (const partFile of new Bun.Glob(
                `storage/session/part/${session.id}/${message.id}/*.json`
              ).scan({
                cwd: fullProjectDir,
                absolute: true,
              })) {
                const dest = path.join(
                  dir,
                  'part',
                  message.id,
                  path.basename(partFile)
                );
                const part = await Bun.file(partFile).json();
                log.info(() => ({ message: 'copying', partFile, dest }));
                await Bun.write(dest, JSON.stringify(part));
              }
            }
          }
        }
      }
    },
    async (dir) => {
      for await (const item of new Bun.Glob('session/*/*.json').scan({
        cwd: dir,
        absolute: true,
      })) {
        const session = await Bun.file(item).json();
        if (!session.projectID) continue;
        if (!session.summary?.diffs) continue;
        const { diffs } = session.summary;
        await Bun.file(
          path.join(dir, 'session_diff', session.id + '.json')
        ).write(JSON.stringify(diffs));
        await Bun.file(
          path.join(dir, 'session', session.projectID, session.id + '.json')
        ).write(
          JSON.stringify({
            ...session,
            summary: {
              additions: diffs.reduce(
                (sum: any, x: any) => sum + x.additions,
                0
              ),
              deletions: diffs.reduce(
                (sum: any, x: any) => sum + x.deletions,
                0
              ),
            },
          })
        );
      }
    },
    async (dir) => {
      for (const kind of ['session', 'message', 'part'] as const) {
        for await (const file of new Bun.Glob(`${kind}/*/*.json`).scan({
          cwd: dir,
        })) {
          const key = file.slice(0, -5).split(storageSeparator);
          const target = graphPath(key)!;
          using _ = await Lock.write(target);
          if (await Bun.file(target).exists()) continue;
          const [, container, id] = key;
          const content = await Bun.file(path.join(dir, file))
            .json()
            .catch((error) => {
              if (!missing(error)) throw error;
            });
          if (content !== undefined)
            await writeGraph(
              target,
              encodeSessionRecord(
                kind,
                id,
                container,
                legacyOrder(id),
                content
              ),
              { migrate: true }
            );
        }
      }
    },
  ];

  const state = lazy(async () => {
    const dir = path.join(Global.Path.data, 'storage');
    const migration = await Bun.file(path.join(dir, 'migration'))
      .text()
      .then((x) => parseInt(x.trim(), 10))
      .catch(() => 0);
    await fs.mkdir(dir, { recursive: true });
    for (let index = migration; index < MIGRATIONS.length; index++) {
      log.info(() => ({ message: 'running migration', index }));
      const runMigration = MIGRATIONS[index];
      await runMigration(dir).catch((migrationError) => {
        log.error(() => ({
          message: 'failed to run migration',
          index,
          error:
            migrationError instanceof Error
              ? {
                  name: migrationError.name,
                  message: migrationError.message,
                  stack: migrationError.stack,
                }
              : String(migrationError),
        }));
        // Keep the link migration retryable after a partial conversion.
        if (index >= 2) throw migrationError;
      });
      await Bun.write(path.join(dir, 'migration'), (index + 1).toString());
    }
    return {
      dir,
    };
  });

  function graphPath(key: string[]) {
    if (key.length === 3 && isSessionRecordKind(key[0]))
      return path.join(graphDir, ...key) + '.lino';
  }

  function legacyOrder(id: string) {
    return `0-${id}`;
  }

  let lastWrite = 0;
  function nextOrder() {
    // Preserve insertion order across updates and same-millisecond writes.
    const now = Math.floor(
      (performance.timeOrigin + performance.now()) * 1_000
    );
    lastWrite = Math.max(lastWrite + 1, now);
    return `1-${String(lastWrite).padStart(16, '0')}`;
  }

  function missing(error: unknown) {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
  }

  async function readRecord<T>(key: string[], json: string, graph?: string) {
    if (graph) {
      const [kind, container, id] = key;
      const notation = await fs.readFile(graph, 'utf8').catch((error) => {
        if (!missing(error)) throw error;
      });
      if (notation !== undefined && isSessionRecordKind(kind))
        return decodeSessionRecord<T>(notation, kind, id, container);
    }
    return {
      content: (await Bun.file(json).json()) as T,
      order: legacyOrder(key.at(-1)!),
    };
  }

  async function writeGraph(
    target: string,
    notation: string,
    options?: { migrate: true }
  ) {
    const directory = path.dirname(target);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = path.join(directory, `.tmp-${randomUUID()}`);
    try {
      await fs.writeFile(temporary, notation, { mode: 0o600, flag: 'wx' });
      if (options?.migrate) {
        // Publish only if the destination is absent. Another process can have
        // migrated and updated the record since we read the legacy JSON.
        await fs.link(temporary, target).catch((error) => {
          if (error.code !== 'EEXIST') throw error;
        });
      } else {
        await fs.rename(temporary, target);
      }
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }

  export async function remove(key: string[]) {
    const { dir } = await state();
    const json = path.join(dir, ...key) + '.json';
    const graph = graphPath(key);
    return withErrorHandling(async () => {
      using _ = await Lock.write(graph ?? json);
      // Remove the fallback first, so an interrupted delete cannot restore it.
      await fs.rm(json, { force: true });
      if (graph) await fs.rm(graph, { force: true });
    });
  }

  export async function read<T>(key: string[]) {
    const { dir } = await state();
    return withErrorHandling(
      async () => (await readEntry<T>(dir, key)).content
    );
  }

  async function readEntry<T>(dir: string, key: string[]) {
    const json = path.join(dir, ...key) + '.json';
    const graph = graphPath(key);
    using _ = await Lock.read(graph ?? json);
    return readRecord<T>(key, json, graph);
  }

  export async function update<T>(key: string[], fn: (draft: T) => void) {
    const { dir } = await state();
    const json = path.join(dir, ...key) + '.json';
    const graph = graphPath(key);
    return withErrorHandling(async () => {
      using _ = await Lock.write(graph ?? json);
      const { content, order } = await readRecord<T>(key, json, graph);
      fn(content);
      const [kind, container, id] = key;
      if (graph && isSessionRecordKind(kind)) {
        await writeGraph(
          graph,
          encodeSessionRecord(kind, id, container, order, content)
        );
      } else {
        await Bun.write(json, JSON.stringify(content, null, 2));
      }
      return content;
    });
  }

  export async function write<T>(key: string[], content: T) {
    const order = nextOrder();
    const { dir } = await state();
    const json = path.join(dir, ...key) + '.json';
    const graph = graphPath(key);
    return withErrorHandling(async () => {
      using _ = await Lock.write(graph ?? json);
      const [kind, container, id] = key;
      if (graph && isSessionRecordKind(kind)) {
        const previous = await readOrder(id, json, graph);
        await writeGraph(
          graph,
          encodeSessionRecord(kind, id, container, previous ?? order, content)
        );
      } else {
        await Bun.write(json, JSON.stringify(content, null, 2));
      }
    });
  }

  export async function ordered<T>(prefix: string[]): Promise<T[]> {
    const { dir } = await state();
    const records = [];
    for (const key of await list(prefix)) {
      const record = await readEntry<T>(dir, key).catch((error) => {
        // A concurrent delete can remove a listed record before the read.
        if (!missing(error)) throw error;
      });
      if (record) records.push(record);
    }
    records.sort(compareOrder);
    return records.map((entry) => entry.content);
  }

  async function readOrder(id: string, json: string, graph: string) {
    try {
      // The order is the first duplet, so scanning history does not load the
      // payloads of messages behind the current compaction boundary.
      const file = Bun.file(graph);
      const header = await file.slice(0, 2048).text();
      const end = header.indexOf('\n');
      const order =
        sessionRecordOrder(
          id,
          end === -1 ? await file.text() : header.slice(0, end)
        ) ?? sessionRecordOrder(id, await file.text());
      if (order === undefined)
        throw new Error(`Missing order link for session record: ${id}`);
      return order;
    } catch (error) {
      if (!missing(error)) throw error;
      if (await Bun.file(json).exists()) return legacyOrder(id);
    }
  }

  export async function orderedKeys(prefix: ['message', string]) {
    const { dir } = await state();
    const records: { key: string[]; order: string }[] = [];
    for (const key of await list(prefix)) {
      const graph = graphPath(key)!;
      using _ = await Lock.read(graph);
      const order = await readOrder(
        key[2],
        path.join(dir, ...key) + '.json',
        graph
      );
      if (order !== undefined) records.push({ key, order });
    }
    return records.sort(compareOrder).map(({ key }) => key);
  }

  function compareOrder(a: { order: string }, b: { order: string }) {
    return a.order < b.order ? -1 : a.order > b.order ? 1 : 0;
  }

  async function withErrorHandling<T>(body: () => Promise<T>) {
    return body().catch((e) => {
      if (!(e instanceof Error)) throw e;
      const errnoException = e as NodeJS.ErrnoException;
      if (errnoException.code === 'ENOENT') {
        throw new NotFoundError({
          message: `Resource not found: ${errnoException.path}`,
        });
      }
      throw e;
    });
  }

  async function listFiles(dir: string, prefix: string[], extension: string) {
    const files = [];
    try {
      for await (const file of new Bun.Glob(`**/*${extension}`).scan({
        cwd: path.join(dir, ...prefix),
        onlyFiles: true,
      })) {
        files.push(file.slice(0, -extension.length));
      }
    } catch (error) {
      if (!missing(error)) throw error;
    }
    return files;
  }

  export async function list(prefix: string[]) {
    const { dir } = await state();
    const files = await listFiles(dir, prefix, '.json');
    if (isSessionRecordKind(prefix[0])) {
      files.push(...(await listFiles(graphDir, prefix, '.lino')));
    }
    return [...new Set(files)]
      .sort()
      .map((file) => [...prefix, ...file.split(storageSeparator)]);
  }
}
