import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, win32 } from 'node:path';
import { configKinds, type ConfigKind } from './config-store.ts';
import { ConfigError, ConflictError } from './errors.ts';
import { isNotFound } from './json-file.ts';

export const manifestName = 'hactl-sync.json';
export type Body = Record<string, unknown>;

export interface Resource {
  readonly kind: ConfigKind;
  readonly id: string;
}

export type Entry = Resource & ({ readonly file: string } | { readonly delete: true });
export type Fingerprint = string | null;

interface Captured {
  readonly bytes: Buffer;
  readonly body: Body;
}

export interface Workspace {
  readonly root: string;
  readonly entries: readonly Entry[];
  readonly files: ReadonlyMap<string, Captured>;
  readonly manifest: Buffer;
  readonly digest: string;
}

export const keyOf = ({ kind, id }: Resource) => `${kind}:${id}`;
export const object = (value: unknown): value is Body =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const jsonBytes = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
export const bytesHash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export function resource(kind: unknown, id: unknown): Resource {
  if (!configKinds.some((known) => known === kind)) {
    throw new ConfigError('sync kind must be automation, script or scene');
  }
  if (typeof id !== 'string' || !/^[a-z\d_.-]+$/i.test(id) || id === '.' || id === '..') {
    throw new ConfigError('sync IDs must use letters, digits, underscores, dots or hyphens');
  }
  return { kind: kind as ConfigKind, id };
}

function parse(bytes: Buffer, description: string): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new ConfigError(`${description} must contain valid UTF-8 JSON`);
  }
}

function components(file: string): string[] {
  const parts = file.split('/');
  if (
    isAbsolute(file) ||
    win32.isAbsolute(file) ||
    /[\\:]/.test(file) ||
    [...file].some((char) => char.charCodeAt(0) < 32) ||
    !file.endsWith('.json') ||
    parts.some((part) => part === '' || part === '.' || part === '..') ||
    file.toLowerCase() === manifestName
  ) {
    throw new ConfigError('sync body paths must be relative JSON paths inside the workspace');
  }
  return parts;
}

async function checkedFile(root: string, file: string, parts: string[]) {
  let location = root;
  for (const [index, part] of parts.entries()) {
    location = join(location, part);
    // eslint-disable-next-line no-await-in-loop -- Check each parent before traversing it.
    const info = await lstat(location).catch((error: unknown) => {
      if (!isNotFound(error)) throw error;
      throw new ConfigError(`missing sync workspace file "${file}"`);
    });
    if (index === parts.length - 1 ? !info.isFile() : !info.isDirectory()) {
      throw new ConfigError(
        `sync workspace path "${file}" is not a regular file path (symlinks are not allowed)`
      );
    }
    if (index === parts.length - 1) return info;
  }
  throw new ConfigError('empty sync workspace path');
}

export async function requireFreeFile(root: string, file: string): Promise<void> {
  components(file);
  const info = await lstat(join(root, file)).catch((error: unknown) => {
    if (!isNotFound(error)) throw error;
    return undefined;
  });
  if (info !== undefined) throw new ConflictError(`local file "${file}" already exists`);
}

export async function requireSameFile(root: string, file: string, expected: Buffer): Promise<void> {
  await checkedFile(root, file, components(file));
  if (!(await readFile(join(root, file))).equals(expected)) {
    throw new ConflictError('local body changed during sync export');
  }
}

export function manifestBytes(entries: readonly Entry[]): Buffer {
  return jsonBytes({ version: 1, resources: entries });
}

export function inputDigest(
  manifest: Buffer,
  entries: readonly Entry[],
  files: Workspace['files']
): string {
  return bytesHash(
    jsonBytes([
      bytesHash(manifest),
      ...entries.flatMap((entry) =>
        'file' in entry ? [bytesHash(files.get(entry.file)!.bytes)] : []
      )
    ])
  );
}

export async function readWorkspace(cwd: string): Promise<Workspace> {
  const root = await realpath(cwd);
  const manifest = await checkedFile(root, manifestName, [manifestName]);
  const raw = await readFile(join(root, manifestName));
  const data = parse(raw, manifestName);
  if (
    !object(data) ||
    data['version'] !== 1 ||
    !Array.isArray(data['resources']) ||
    Object.keys(data).length !== 2
  ) {
    throw new ConfigError(`${manifestName} must contain only version 1 and a resources array`);
  }
  const keys = new Set<string>();
  const paths = new Set<string>();
  const inodes = new Set([`${manifest.dev}:${manifest.ino}`]);
  const entries: Entry[] = [];
  const files = new Map<string, Captured>();
  /* eslint-disable no-await-in-loop -- Bound IO and stop at the first invalid entry. */
  for (const item of data['resources'] as unknown[]) {
    if (!object(item) || Object.keys(item).length !== 3) {
      throw new ConfigError('sync entries must contain only kind, id and file or delete');
    }
    const ref = resource(item['kind'], item['id']);
    const key = keyOf(ref);
    if (keys.has(key)) throw new ConfigError(`duplicate sync identity "${key}"`);
    keys.add(key);
    if (item['delete'] === true) {
      entries.push({ ...ref, delete: true });
      continue;
    }
    const file = item['file'];
    if (typeof file !== 'string') {
      throw new ConfigError('sync entries require a body file or an explicit delete: true');
    }
    const parts = components(file);
    const info = await checkedFile(root, file, parts);
    const inode = `${info.dev}:${info.ino}`;
    if (paths.has(file) || inodes.has(inode))
      throw new ConfigError(`duplicate sync path "${file}"`);
    paths.add(file);
    inodes.add(inode);
    const bytes = await readFile(join(root, file));
    const body = parse(bytes, file);
    if (!object(body)) throw new ConfigError(`sync body "${file}" must be a JSON object`);
    files.set(file, { bytes, body });
    entries.push({ ...ref, file });
  }
  /* eslint-enable no-await-in-loop */
  return { root, entries, files, manifest: raw, digest: inputDigest(raw, entries, files) };
}
