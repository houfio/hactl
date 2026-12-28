import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { configHash } from '../apply/store.ts';
import { UsageError, ConfigError, ConflictError } from '../core/errors.ts';
import { errorMessage, sha256 } from '../core/util.ts';
import {
  referenceRules,
  syncKind,
  syncKinds,
  type Syncable,
  type SyncKind
} from '../kinds/index.ts';
import { parseYamlMapping } from '../local/input.ts';
import { isNotFound } from '../local/json-file.ts';

export async function inspectPath(path: string) {
  return lstat(path).catch((error: unknown) => {
    if (isNotFound(error)) return undefined;
    throw new ConfigError(`Cannot inspect "${path}": ${errorMessage(error)}`);
  });
}

export const itemPath = (name: SyncKind, id: string): string => {
  const kind = syncKind(name);
  if (kind.singleton) return kind.singleton.path;
  return kind.write.input.type === 'dir'
    ? `${kind.sync.folder}/${id}`
    : `${kind.sync.folder}/${id}.yaml`;
};

export interface Target {
  readonly kind: SyncKind;
  readonly id: string;
}

export interface WorkspaceItem extends Target {
  readonly path: string;
}

const genericId = /^[a-z0-9_.-]+$/i;

export function checkTarget(kind: SyncKind, id: string) {
  syncKind(kind).write.checkId(id);
  if (!safeName(id)) throw new UsageError(`Invalid ${kind} id "${id}"`);
}

const safeName = (name: string) => name !== '.' && name !== '..' && genericId.test(name);

/** The filesystem safety check plus the kind's own `write.checkId`. */
export function validId(kind: Syncable, name: string): boolean {
  if (!safeName(name)) {
    return false;
  }
  try {
    kind.write.checkId(name);
    return true;
  } catch (exc) {
    if (exc instanceof UsageError || exc instanceof ConflictError) {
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
export async function scanWorkspace(
  root: string,
  kinds: readonly SyncKind[] = syncKinds
): Promise<WorkspaceItem[]> {
  const items: WorkspaceItem[] = [];
  for (const name of kinds) {
    const kind = syncKind(name);
    if (kind.singleton) {
      const path = join(root, kind.singleton.path);
      const stat = await inspectPath(path);
      if (!stat) continue;
      if (!stat.isFile()) throw new ConfigError(`"${kind.singleton.path}" is not a file`);
      items.push({ kind: name, id: kind.singleton.id, path });
      continue;
    }
    const { folder } = kind.sync;
    const { dir, exists } = await inspectFolder(root, kind);
    if (!exists) continue;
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
export async function inspectFolder(root: string, kind: Syncable) {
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
  return { dir, exists: stat !== undefined };
}

async function fileBytes(item: WorkspaceItem) {
  return readFile(item.path).catch((exc: unknown) => {
    throw new ConfigError(`cannot read "${itemPath(item.kind, item.id)}": ${errorMessage(exc)}`);
  });
}

export class InvalidInput extends ConfigError {}

export async function readSyncInput(item: WorkspaceItem): Promise<unknown> {
  const kind = syncKind(item.kind);
  const input = kind.write.input;
  try {
    if (input.type === 'dir') {
      const source = await input.read(item.path);
      if (source === undefined) {
        throw new ConfigError(`"${kind.sync.folder}/${item.id}" does not exist`);
      }
      return source;
    }
    const label = itemPath(item.kind, item.id);
    const bytes = await fileBytes(item);
    if (input.type === 'source') return input.parse(bytes);
    const parsed = parseYamlMapping(bytes.toString('utf8'), `"${label}"`);
    try {
      return kind.sync.fileInput?.(parsed, label) ?? parsed;
    } catch (error) {
      if (error instanceof ConfigError) throw new InvalidInput(error.message, error.hint);
      throw error;
    }
  } catch (exc) {
    if (exc instanceof UsageError) {
      throw new InvalidInput(
        input.type === 'source' ? `${itemPath(item.kind, item.id)}: ${exc.message}` : exc.message
      );
    }
    throw exc;
  }
}

export async function localHash(item: WorkspaceItem): Promise<string> {
  const kind = syncKind(item.kind);
  if (kind.write.input.type === 'source') return sha256(await fileBytes(item));
  try {
    if ('localHash' in kind.sync) {
      const hash = await kind.sync.localHash(item.path);
      if (hash === undefined) throw new ConfigError(`Missing "${item.path}"`);
      return hash;
    }
    const input = await readSyncInput(item);
    const { form } = await kind.write.prepare(item.id, input, { absent: true }, referenceRules);
    return configHash(form);
  } catch (error) {
    if (error instanceof UsageError) throw new ConfigError(`${item.path}: ${error.message}`);
    throw error;
  }
}
