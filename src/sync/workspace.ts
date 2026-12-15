import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseYamlMapping } from '../apply/input.ts';
import { UsageError, ConfigError } from '../core/errors.ts';
import { errorMessage } from '../core/util.ts';
import { syncKind, syncKinds, type Syncable, type SyncKind } from '../kinds/index.ts';
import { isNotFound } from '../local/json-file.ts';

export const itemPath = (name: SyncKind, id: string): string => {
  const kind = syncKind(name);
  return kind.write.input.type === 'dir'
    ? `${kind.sync.folder}/${id}`
    : `${kind.sync.folder}/${id}.yaml`;
};

export interface WorkspaceItem {
  readonly kind: SyncKind;
  readonly id: string;
  readonly path: string;
}

const genericId = /^[a-z0-9_.-]+$/i;

/** The filesystem safety check plus the kind's own `write.checkId`. */
export function validId(kind: Syncable, name: string): boolean {
  if (name === '.' || name === '..' || !genericId.test(name)) {
    return false;
  }
  try {
    kind.write.checkId(name);
    return true;
  } catch (exc) {
    if (exc instanceof UsageError) {
      return false;
    }
    throw exc;
  }
}

/**
 * Finds the managed candidates under the kind folders. Anything else in the
 * workspace is ignored; a wrong entry inside a kind folder is config_error.
 */
/* eslint-disable no-await-in-loop -- Entries are checked in sorted order so the first bad one is named. */
export async function scanWorkspace(root: string): Promise<WorkspaceItem[]> {
  const items: WorkspaceItem[] = [];
  for (const name of syncKinds) {
    const kind = syncKind(name);
    const { folder } = kind.sync;
    const dir = join(root, folder);
    const stat = await lstat(dir).catch((exc: unknown) => {
      if (isNotFound(exc)) {
        return undefined;
      }
      throw exc;
    });
    if (stat === undefined) {
      continue;
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new ConfigError(`"${folder}" is not a directory in this workspace`);
    }
    for (const entry of (await readdir(dir)).sort()) {
      const path = join(dir, entry);
      const item = await lstat(path);
      const label = `${folder}/${entry}`;
      if (kind.write.input.type === 'dir') {
        if (!item.isDirectory() || item.isSymbolicLink() || !validId(kind, entry)) {
          throw new ConfigError(
            `"${label}" is not a ${name} directory: ${folder} holds only ${kind.sync.item ?? '<id>'}/ directories`
          );
        }
        items.push({ kind: name, id: entry, path });
      } else {
        if (!item.isFile() || item.isSymbolicLink() || !entry.endsWith('.yaml')) {
          throw new ConfigError(`"${label}" is not a <id>.yaml file`);
        }
        const id = entry.slice(0, -'.yaml'.length);
        if (!validId(kind, id)) {
          throw new ConfigError(`"${label}" does not name a valid ${name} id`);
        }
        items.push({ kind: name, id, path });
      }
    }
  }
  return items;
}
/* eslint-enable no-await-in-loop */

/** The kind folder, refusing a symlink or file that would redirect writes outside it. */
export async function assertFolder(root: string, kind: Syncable): Promise<string> {
  const dir = join(root, kind.sync.folder);
  const stat = await lstat(dir).catch((exc: unknown) => {
    if (isNotFound(exc)) {
      return undefined;
    }
    throw exc;
  });
  if (stat !== undefined && (stat.isSymbolicLink() || !stat.isDirectory())) {
    throw new ConfigError(`"${kind.sync.folder}" is not a directory in this workspace`);
  }
  return dir;
}

/** The parsed workspace input for one op: a YAML mapping, or a dir kind's `input.read`. */
export async function readSyncInput(item: WorkspaceItem): Promise<unknown> {
  const kind = syncKind(item.kind);
  const input = kind.write.input;
  if (input.type === 'dir') {
    try {
      const source = await input.read(item.path);
      if (source === undefined) {
        throw new ConfigError(`"${kind.sync.folder}/${item.id}" does not exist`);
      }
      return source;
    } catch (exc) {
      if (exc instanceof UsageError) {
        throw new ConfigError(exc.message);
      }
      throw exc;
    }
  }
  let text: string;
  try {
    text = await readFile(item.path, 'utf8');
  } catch (exc) {
    throw new ConfigError(`cannot read "${itemPath(item.kind, item.id)}": ${errorMessage(exc)}`);
  }
  try {
    const parsed = parseYamlMapping(text, `"${itemPath(item.kind, item.id)}"`);
    return kind.sync.fileInput?.(parsed, itemPath(item.kind, item.id)) ?? parsed;
  } catch (exc) {
    if (exc instanceof UsageError) {
      throw new ConfigError(exc.message);
    }
    throw exc;
  }
}
