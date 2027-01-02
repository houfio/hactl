import { mkdir, rmdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ConfigError, ConflictError } from '../core/errors.ts';
import { findProjectFile, readProject } from '../local/settings.ts';
import { inspectPath } from './workspace.ts';

export interface WorkspaceOptions {
  readOnly: boolean;
  targetedPull?: boolean;
}

export async function configuredPaths(cwd: string) {
  const project = await findProjectFile(cwd);
  if (!project) return { root: cwd, paths: [] };
  const settings = await readProject(project);
  if (!settings) throw new ConflictError(`${project} disappeared during workspace discovery`);
  if (settings.workspace === undefined) return { root: cwd, paths: [] };
  let root = dirname(project);
  const paths = [root];
  for (const part of settings.workspace.split('/')) {
    if (!part || part === '.') continue;
    root = join(root, part);
    paths.push(root);
  }
  return { root, paths };
}

export async function withRoot<T>(
  cwd: string,
  options: WorkspaceOptions,
  run: (root: string, check: () => Promise<void>) => Promise<T>
) {
  const { root, paths } = await configuredPaths(cwd);
  const identities = new Map<string, string | undefined>();
  const created: string[] = [];
  /* eslint-disable no-await-in-loop -- Inspect and create one component at a time. */
  async function check() {
    for (const [path, identity] of identities) {
      const stat = await inspectPath(path);
      if (
        stat
          ? !stat.isDirectory() || `${stat.dev}:${stat.ino}` !== identity
          : identity !== undefined
      )
        throw new ConflictError(`Workspace path changed during sync: ${path}`);
    }
  }
  try {
    for (const path of paths) {
      let stat = await inspectPath(path);
      if (!stat) {
        if (!options.targetedPull || path === paths[0])
          throw new ConfigError(
            `Workspace directory does not exist: ${root}`,
            'Start with hactl sync pull <kind> <id>.'
          );
        if (!options.readOnly) {
          await check();
          try {
            await mkdir(path);
            created.push(path);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
              throw new ConfigError(
                `Cannot create workspace directory "${path}": ${String(error)}`
              );
          }
          stat = await inspectPath(path);
          if (!stat) throw new ConflictError(`Workspace directory disappeared: ${path}`);
        }
      }
      if (stat && !stat.isDirectory())
        throw new ConfigError(`Workspace path must be a directory, not a file or symlink: ${path}`);
      identities.set(path, stat ? `${stat.dev}:${stat.ino}` : undefined);
    }
    await check();
    return await run(root, check);
  } catch (error) {
    // Never remove a replaced directory or another writer's contents.
    for (const path of created.reverse()) {
      if (!identities.has(path)) break;
      try {
        await check();
        await rmdir(path);
        identities.delete(path);
      } catch {
        break;
      }
    }
    throw error;
  }
  /* eslint-enable no-await-in-loop */
}
