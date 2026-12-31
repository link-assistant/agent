import z from 'zod';
import * as path from 'path';
import * as fs from 'fs/promises';
import { Tool } from './tool';
import { FileTime } from '../file/time';
import { Bus } from '../bus';
import { FileWatcher } from '../file/watcher';
import { Instance } from '../project/instance';
import { Patch } from '../patch';
import { Permission } from '../permission';
import { createTwoFilesPatch } from 'diff';

const PatchParams = z.object({
  patchText: z
    .string()
    .describe('The full patch text that describes all changes to be made'),
});

export const PatchTool = Tool.define('patch', {
  description:
    'Apply a patch to modify multiple files. Supports adding, updating, and deleting files with context-aware changes.',
  parameters: PatchParams,
  async execute(params, ctx) {
    if (!params.patchText) {
      throw new Error('patchText is required');
    }

    // Parse the patch to get hunks
    let hunks: Patch.Hunk[];
    try {
      const parseResult = Patch.parsePatch(params.patchText);
      hunks = parseResult.hunks;
    } catch (error) {
      throw new Error(`Failed to parse patch: ${error}`);
    }

    if (hunks.length === 0) {
      throw new Error('No file changes found in patch');
    }

    // Acquire locks in canonical order, so overlapping multi-file edits cannot
    // deadlock or silently overwrite another call's work.
    const paths = hunks
      .flatMap((h) =>
        h.type === 'update' && h.move_path ? [h.path, h.move_path] : [h.path]
      )
      .map(FileTime.normalize)
      .sort();
    if (new Set(paths).size !== paths.length)
      throw new Error('Duplicate patch destination');
    const lock = (index: number): Promise<Tool.Result> =>
      index === paths.length
        ? apply(hunks, ctx)
        : FileTime.withLock(paths[index], () => lock(index + 1));
    return lock(0);
  },
});

async function apply(hunks: Patch.Hunk[], ctx: Tool.Context) {
  const fileChanges: Array<{
    filePath: string;
    original?: Buffer;
    newContent: string | Buffer;
    mode?: number;
    type: 'add' | 'update' | 'delete' | 'move';
    movePath?: string;
  }> = [];

  let totalDiff = '';

  for (const hunk of hunks) {
    const filePath = path.resolve(Instance.directory, hunk.path);

    switch (hunk.type) {
      case 'add': {
        const oldContent = '';
        const newContent = hunk.contents;
        const diff = createTwoFilesPatch(
          filePath,
          filePath,
          oldContent,
          newContent
        );

        fileChanges.push({
          filePath,
          newContent,
          type: 'add',
        });

        totalDiff += diff + '\n';
        break;
      }

      case 'update':
        if (!hunk.chunks.length && !hunk.move_path)
          throw new Error('Missing update hunks');
        // Check if file exists for update
        const stats = await fs.stat(filePath).catch(() => null);
        if (!stats || stats.isDirectory()) {
          throw new Error(`File not found or is directory: ${filePath}`);
        }

        // Read file and update time tracking (like edit tool does)
        if (FileTime.get(ctx.sessionID, filePath))
          await FileTime.assert(ctx.sessionID, filePath);
        // A move without edits is a byte operation, including for binary files.
        // Preserve ordinary permissions, never set privileged mode bits.
        const mode = stats.mode & 0o777;
        const original = await fs.readFile(filePath);
        if (hunk.move_path && !hunk.chunks.length) {
          fileChanges.push({
            filePath,
            original,
            newContent: original,
            mode,
            type: 'move',
            movePath: path.resolve(Instance.directory, hunk.move_path),
          });
          break;
        }
        const oldContent = new TextDecoder('utf-8', {
          fatal: true,
          ignoreBOM: true,
        }).decode(original);
        let newContent = oldContent;

        // Apply the update chunks to get new content
        try {
          const fileUpdate = Patch.deriveNewContentsFromChunks(
            filePath,
            hunk.chunks,
            oldContent
          );
          newContent = fileUpdate.content;
        } catch (error) {
          throw new Error(`Failed to apply update to ${filePath}: ${error}`);
        }

        const diff = createTwoFilesPatch(
          filePath,
          filePath,
          oldContent,
          newContent
        );

        fileChanges.push({
          filePath,
          original,
          newContent,
          mode,
          type: hunk.move_path ? 'move' : 'update',
          movePath: hunk.move_path
            ? path.resolve(Instance.directory, hunk.move_path)
            : undefined,
        });

        totalDiff += diff + '\n';
        break;

      case 'delete':
        // Check if file exists for deletion
        if (FileTime.get(ctx.sessionID, filePath))
          await FileTime.assert(ctx.sessionID, filePath);
        const contentToDelete = await fs.readFile(filePath);
        const deleteDiff = createTwoFilesPatch(
          filePath,
          filePath,
          contentToDelete.toString('utf8'),
          ''
        );

        fileChanges.push({
          filePath,
          original: contentToDelete,
          newContent: '',
          type: 'delete',
        });

        totalDiff += deleteDiff + '\n';
        break;
    }
  }

  // Permission enforcement (issue #271). Patching mutates the filesystem and
  // is governed by the `edit` policy. `auto` allows; plan/readonly deny;
  // `ask` emits a JSON permission request per affected file.
  for (const change of fileChanges) {
    await Permission.check({
      type: 'edit',
      title: change.movePath ?? change.filePath,
      sessionID: ctx.sessionID,
      messageID: ctx.messageID,
      callID: ctx.callID,
      metadata: {
        filePath: change.filePath,
        movePath: change.movePath,
        changeType: change.type,
      },
    });
  }

  // Approvals may take time. Recheck the snapshots before the first write.
  for (const change of fileChanges) {
    if (
      change.original &&
      !(await fs.readFile(change.filePath)).equals(change.original)
    )
      throw new Error('File changed while approving patch: ' + change.filePath);
    const target =
      change.movePath ?? (change.type === 'add' ? change.filePath : undefined);
    if (
      target &&
      (await fs.lstat(target).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      }))
    )
      throw new Error('Patch destination already exists: ' + target);
  }
  ctx.abort.throwIfAborted();

  // Apply the changes
  const changedFiles: string[] = [];

  for (const change of fileChanges) {
    switch (change.type) {
      case 'add':
        // Create parent directories
        const addDir = path.dirname(change.filePath);
        if (addDir !== '.' && addDir !== '/') {
          await fs.mkdir(addDir, { recursive: true });
        }
        await fs.writeFile(change.filePath, change.newContent, { flag: 'wx' });
        changedFiles.push(change.filePath);
        break;

      case 'update':
        await fs.writeFile(change.filePath, change.newContent, 'utf-8');
        changedFiles.push(change.filePath);
        break;

      case 'move':
        if (change.movePath) {
          // Create parent directories for destination
          const moveDir = path.dirname(change.movePath);
          if (moveDir !== '.' && moveDir !== '/') {
            await fs.mkdir(moveDir, { recursive: true });
          }
          // Write to new location
          await fs.writeFile(change.movePath, change.newContent, {
            flag: 'wx',
            mode: change.mode,
          });
          // Remove original
          await fs.unlink(change.filePath);
          changedFiles.push(change.movePath);
        }
        break;

      case 'delete':
        await fs.unlink(change.filePath);
        changedFiles.push(change.filePath);
        break;
    }

    // Update file time tracking
    FileTime.read(ctx.sessionID, change.filePath);
    if (change.movePath) {
      FileTime.read(ctx.sessionID, change.movePath);
    }
  }

  // Publish file change events
  for (const filePath of changedFiles) {
    await Bus.publish(FileWatcher.Event.Updated, {
      file: filePath,
      event: 'change',
    });
  }

  // Generate output summary
  const relativePaths = changedFiles.map((filePath) =>
    path.relative(Instance.worktree, filePath)
  );
  const summary = `${fileChanges.length} files changed`;

  return {
    title: summary,
    metadata: {
      diff: totalDiff,
      changes: fileChanges.map((c) => ({
        path: c.filePath,
        kind: c.type === 'move' ? 'update' : c.type,
        movePath: c.movePath,
      })),
    },
    output: `Patch applied successfully. ${summary}:\n${relativePaths.map((p) => `  ${p}`).join('\n')}`,
  };
}
