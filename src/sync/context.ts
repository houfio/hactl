import { dirname, join } from 'node:path';
import type { ResourceEnv } from '../apply/types.ts';
import { ConfigError } from '../core/errors.ts';
import { resolveActiveContext } from '../local/active.ts';
import { findProjectFile, loadSelection, readProject } from '../local/settings.ts';
import type { Workspace } from './guard.ts';
import { lockName } from './lock.ts';
import { configuredPaths } from './root.ts';
import { inspectPath } from './workspace.ts';

type Resolve = typeof resolveActiveContext;

/** The project file that applies to `cwd`, and the context its workspace belongs to. */
async function workspaceOwner(cwd: string) {
  const path = await findProjectFile(cwd);
  return { path, owner: path && (await readProject(path))?.context };
}

/**
 * The active context, if the workspace belongs to it. Against another instance every tracked item
 * would look deleted. `start` allows a folder that is not a workspace yet.
 */
export async function workspaceContext(
  context: ResourceEnv,
  { stored }: Workspace,
  intent: Parameters<Resolve>[1],
  transport: Parameters<Resolve>[2],
  start = false
): ReturnType<Resolve> {
  const { path, owner } = await workspaceOwner(context.cwd);
  if (owner === undefined) {
    if (stored || !start)
      throw new ConfigError(
        'this workspace names no context, so its files could reach the wrong instance',
        `Run \`hactl context use <name> --project\` in ${path ? dirname(path) : context.cwd} with the context the files belong to.`
      );
  } else {
    const selected = await loadSelection(context);
    if (selected?.name !== owner)
      throw new ConfigError(
        `this workspace belongs to context "${owner}" (${path}), but HACTL_CONTEXT selects "${selected?.name}"`,
        `Unset HACTL_CONTEXT, or use a separate workspace for "${selected?.name}".`
      );
  }
  return resolveActiveContext(context, intent, transport);
}

/** Refuses a project selection in `cwd` that would move a workspace to another context. */
export async function checkWorkspaceOwner(cwd: string, name: string): Promise<void> {
  const { path, owner } = await workspaceOwner(cwd);
  if (path === undefined || owner === undefined || owner === name) return;
  const { root } = await configuredPaths(cwd);
  // Anywhere else in the project, a new project file starts a workspace of its own.
  if (dirname(path) !== cwd && root !== cwd) return;
  if (await inspectPath(join(root, lockName)))
    throw new ConfigError(
      `the workspace in ${root} belongs to context "${owner}"`,
      `Use a separate workspace for "${name}". To move this one on purpose, edit "context" in ${path}.`
    );
}
