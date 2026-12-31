import { traceStream } from '../cli/stream-trace';
import { lines } from '../util/lines';
import path from 'path';
import fs from 'fs/promises';
import { Log } from '../util/log';
import { Global } from '../global';
import z from 'zod';
import { Config } from '../config/file-config';
import { Instance } from '../project/instance';

export namespace Snapshot {
  const log = Log.create({ service: 'snapshot' });

  // Bun Shell duplicates the CLI's stdin for every command. A snapshot
  // must never compete with a live prompt or approval pipe on Windows.
  function spawnGit(args: string[], cwd: string, snapshot = true) {
    const repo = snapshot
      ? ['--git-dir', gitdir(), '--work-tree', Instance.worktree]
      : [];
    traceStream('snapshot.spawn');
    return Bun.spawn(['git', ...repo, ...args], {
      cwd,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
  }

  async function runGit(
    args: string[],
    cwd = Instance.worktree,
    snapshot = true
  ) {
    const proc = spawnGit(args, cwd, snapshot);
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    traceStream('snapshot.exit');
    return { exitCode, stdout, stderr };
  }

  const add = () => runGit(['add', '.'], Instance.directory);
  const noCrlf = ['-c', 'core.autocrlf=false'];

  export async function track() {
    if (Instance.project.vcs !== 'git') return;
    const cfg = await Config.get();
    if (cfg.snapshot === false) return;
    const git = gitdir();
    if (await fs.mkdir(git, { recursive: true })) {
      await runGit(['init']);
      await runGit(['config', 'core.autocrlf', 'false']);
      log.info(() => ({ message: 'initialized' }));
    }
    const objects = await runGit(
      ['rev-parse', '--path-format=absolute', '--git-path', 'objects'],
      Instance.worktree,
      false
    );
    if (objects.exitCode === 0) {
      const info = path.join(git, 'objects', 'info');
      await fs.mkdir(info, { recursive: true });
      await fs.writeFile(
        path.join(info, 'alternates'),
        `${objects.stdout.trim()}\n`
      );
    } else {
      log.warn(() => ({
        message: 'failed to resolve repository objects',
        exitCode: objects.exitCode,
        stderr: objects.stderr,
      }));
    }
    await add();
    const { stdout: hash } = await runGit(['write-tree'], Instance.directory);
    log.info(() => ({
      message: 'tracking',
      hash,
      cwd: Instance.directory,
      git,
    }));
    return hash.trim();
  }

  export const Patch = z.object({
    hash: z.string(),
    files: z.string().array(),
  });
  export type Patch = z.infer<typeof Patch>;

  export async function patch(hash: string): Promise<Patch> {
    await add();
    const result = await runGit(
      [...noCrlf, 'diff', '--name-only', hash, '--', '.'],
      Instance.directory
    );

    // If git diff fails, return empty patch
    if (result.exitCode !== 0) {
      log.warn(() => ({
        message: 'failed to get diff',
        hash,
        exitCode: result.exitCode,
      }));
      return { hash, files: [] };
    }

    const files = result.stdout;
    return {
      hash,
      files: files
        .trim()
        .split('\n')
        .map((x) => x.trim())
        .filter(Boolean)
        .map((x) => path.join(Instance.worktree, x)),
    };
  }

  export async function restore(snapshot: string) {
    log.info(() => ({ message: 'restore', commit: snapshot }));
    let result = await runGit(['read-tree', snapshot]);
    if (result.exitCode === 0)
      result = await runGit(['checkout-index', '-a', '-f']);

    if (result.exitCode !== 0) {
      log.error(() => ({
        message: 'failed to restore snapshot',
        snapshot,
        exitCode: result.exitCode,
        stderr: result.stderr,
        stdout: result.stdout,
      }));
    }
  }

  export async function revert(patches: Patch[]) {
    const files = new Set<string>();
    for (const item of patches) {
      for (const file of item.files) {
        if (files.has(file)) continue;
        log.info(() => ({ message: 'reverting', file, hash: item.hash }));
        const result = await runGit(['checkout', item.hash, '--', file]);
        if (result.exitCode !== 0) {
          const relativePath = path.relative(Instance.worktree, file);
          const checkTree = await runGit([
            'ls-tree',
            item.hash,
            '--',
            relativePath,
          ]);
          if (checkTree.exitCode === 0 && checkTree.stdout.trim()) {
            log.info(() => ({
              message: 'file existed in snapshot but checkout failed, keeping',
              file,
            }));
          } else {
            log.info(() => ({
              message: 'file did not exist in snapshot, deleting',
              file,
            }));
            await fs.unlink(file).catch(() => {});
          }
        }
        files.add(file);
      }
    }
  }

  export async function diff(hash: string) {
    await add();
    const result = await runGit([...noCrlf, 'diff', hash, '--', '.']);

    if (result.exitCode !== 0) {
      log.warn(() => ({
        message: 'failed to get diff',
        hash,
        exitCode: result.exitCode,
        stderr: result.stderr,
        stdout: result.stdout,
      }));
      return '';
    }

    return result.stdout.trim();
  }

  export const FileDiff = z
    .object({
      file: z.string(),
      before: z.string(),
      after: z.string(),
      additions: z.number(),
      deletions: z.number(),
    })
    .meta({
      ref: 'FileDiff',
    });
  export type FileDiff = z.infer<typeof FileDiff>;
  export async function diffFull(
    from: string,
    to: string
  ): Promise<FileDiff[]> {
    const result: FileDiff[] = [];
    const proc = spawnGit(
      [...noCrlf, 'diff', '--no-renames', '--numstat', from, to, '--', '.'],
      Instance.directory
    );
    const stderr = proc.stderr.pipeTo(new WritableStream()).catch(() => {});
    try {
      for await (const line of lines(proc.stdout)) {
        if (!line) continue;
        const [additions, deletions, file] = line.split('\t');
        const isBinaryFile = additions === '-' && deletions === '-';
        const show = async (hash: string) =>
          isBinaryFile
            ? ''
            : (await runGit([...noCrlf, 'show', hash + ':' + file])).stdout;
        const before = await show(from);
        const after = await show(to);
        result.push({
          file,
          before,
          after,
          additions: parseInt(additions),
          deletions: parseInt(deletions),
        });
      }
      await proc.exited;
      return result;
    } finally {
      if (proc.exitCode === null) proc.kill();
      await Promise.all([stderr, proc.exited]);
    }
  }

  function gitdir() {
    const project = Instance.project;
    return path.join(Global.Path.data, 'snapshot', project.id);
  }
}
