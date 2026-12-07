import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, win32 } from 'node:path';
import { componentDomainPattern, localManifest, type PresentManifest } from './components.ts';
import { configKinds, type ConfigKind } from './config-store.ts';
import { parseDashboardYaml } from './dashboard-body.ts';
import { ConfigError, ConflictError, UsageError } from './errors.ts';
import { isNotFound } from './json-file.ts';
import { jsonBytes } from './state-files.ts';

export const manifestName = 'hactl-sync.json';
export type Body = Record<string, unknown>;

export type SyncKind = ConfigKind | 'dashboard' | 'custom-component';

export interface Resource {
  readonly kind: SyncKind;
  readonly id: string;
}

export type Entry = Resource &
  ({ readonly file: string } | { readonly dir: string } | { readonly delete: true });
export type Fingerprint = string | null;

interface Captured {
  readonly bytes: Buffer;
  readonly body: Body;
}

export interface CapturedDir {
  readonly manifest: PresentManifest;
  readonly files: ReadonlyMap<string, Buffer>;
}

export interface Workspace {
  readonly root: string;
  readonly entries: readonly Entry[];
  readonly files: ReadonlyMap<string, Captured>;
  readonly dirs: ReadonlyMap<string, CapturedDir>;
  readonly manifest: Buffer;
  readonly digest: string;
}

export const keyOf = ({ kind, id }: Resource) => `${kind}:${id}`;
export const object = (value: unknown): value is Body =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
export const bytesHash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export function resource(kind: unknown, id: unknown): Resource {
  if (
    !configKinds.some((known) => known === kind) &&
    kind !== 'dashboard' &&
    kind !== 'custom-component'
  ) {
    throw new ConfigError(
      'sync kind must be automation, script, scene, dashboard or custom-component'
    );
  }
  if (typeof id !== 'string' || !/^[a-z\d_.-]+$/i.test(id) || id === '.' || id === '..') {
    throw new ConfigError('sync IDs must use letters, digits, underscores, dots or hyphens');
  }
  if (kind === 'custom-component' && !componentDomainPattern.test(id)) {
    throw new ConfigError('custom-component sync IDs must be lowercase component domains');
  }
  return { kind: kind as SyncKind, id };
}

function parse(bytes: Buffer, description: string): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new ConfigError(`${description} must contain valid UTF-8 JSON`);
  }
}

function relativePath(file: string, what: string): string[] {
  const parts = file.split('/');
  if (
    isAbsolute(file) ||
    win32.isAbsolute(file) ||
    /[\\:]/.test(file) ||
    [...file].some((char) => char.charCodeAt(0) < 32) ||
    parts.some((part) => part === '' || part === '.' || part === '..') ||
    file.toLowerCase() === manifestName
  ) {
    throw new ConfigError(`sync ${what} paths must be relative paths inside the workspace`);
  }
  return parts;
}

function components(file: string): string[] {
  if (!file.endsWith('.json')) {
    throw new ConfigError('sync body paths must be relative JSON paths inside the workspace');
  }
  return relativePath(file, 'body');
}

function dashboardFile(file: string): string[] {
  if (!file.endsWith('.yaml') && !file.endsWith('.yml')) {
    throw new ConfigError('sync dashboard paths must be relative .yaml or .yml paths');
  }
  return relativePath(file, 'dashboard');
}

function componentDir(dir: string): string[] {
  return relativePath(dir, 'directory');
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

async function checkedDir(root: string, dir: string, parts: string[]) {
  let location = root;
  let info;
  for (const part of parts) {
    location = join(location, part);
    // eslint-disable-next-line no-await-in-loop -- Check each parent before traversing it.
    info = await lstat(location).catch((error: unknown) => {
      if (!isNotFound(error)) throw error;
      throw new ConfigError(`missing sync workspace directory "${dir}"`);
    });
    if (!info.isDirectory()) {
      throw new ConfigError(
        `sync workspace path "${dir}" is not a real directory path (symlinks are not allowed)`
      );
    }
  }
  return info!;
}

export async function requireFreeFile(root: string, file: string): Promise<void> {
  relativePath(file, 'body');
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
  files: Workspace['files'],
  dirs: Workspace['dirs']
): string {
  return bytesHash(
    jsonBytes([
      bytesHash(manifest),
      ...entries.flatMap((entry) => {
        if ('file' in entry) return [bytesHash(files.get(entry.file)!.bytes)];
        if ('dir' in entry) return [`dir:${entry.dir}`, dirs.get(entry.dir)!.manifest.hash];
        return [];
      })
    ])
  );
}

const insideDir = (path: string[], dir: string[]): boolean =>
  path.length > dir.length && dir.every((part, index) => path[index] === part);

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
  const dirs = new Map<string, CapturedDir>();
  const dirPaths: { readonly dir: string; readonly parts: string[] }[] = [];
  /* eslint-disable no-await-in-loop -- Bound IO and stop at the first invalid entry. */
  for (const item of data['resources'] as unknown[]) {
    if (!object(item) || Object.keys(item).length !== 3) {
      throw new ConfigError('sync entries must contain only kind, id and file, dir or delete');
    }
    const ref = resource(item['kind'], item['id']);
    const key = keyOf(ref);
    if (keys.has(key)) throw new ConfigError(`duplicate sync identity "${key}"`);
    keys.add(key);
    if (item['delete'] === true) {
      if (ref.kind === 'dashboard' || ref.kind === 'custom-component') {
        throw new ConfigError(`${ref.kind} tombstones are not supported`);
      }
      entries.push({ ...ref, delete: true });
      continue;
    }
    if (typeof item['dir'] === 'string') {
      if (ref.kind !== 'custom-component') {
        throw new ConfigError('only custom-component entries can own a directory');
      }
      const dir = item['dir'];
      const parts = componentDir(dir);
      const info = await checkedDir(root, dir, parts);
      const inode = `${info.dev}:${info.ino}`;
      if (paths.has(dir.toLowerCase()) || inodes.has(inode)) {
        throw new ConfigError(`duplicate sync path "${dir}"`);
      }
      let tree;
      try {
        tree = await localManifest(join(root, dir));
      } catch (error) {
        throw error instanceof UsageError ? new ConfigError(error.message) : error;
      }
      if (tree.absent) {
        throw new ConfigError(`missing sync workspace directory "${dir}"`);
      }
      const captured = new Map<string, Buffer>();
      for (const file of tree.files) {
        captured.set(file.path, await readFile(join(root, dir, ...file.path.split('/'))));
      }
      paths.add(dir.toLowerCase());
      inodes.add(inode);
      dirPaths.push({ dir, parts: parts.map((part) => part.toLowerCase()) });
      dirs.set(dir, { manifest: tree, files: captured });
      entries.push({ ...ref, dir });
      continue;
    }
    const file = item['file'];
    if (typeof file !== 'string') {
      throw new ConfigError(
        ref.kind === 'custom-component'
          ? 'custom-component entries require a dir path'
          : 'sync entries require a body file or an explicit delete: true'
      );
    }
    const parts = ref.kind === 'dashboard' ? dashboardFile(file) : components(file);
    const info = await checkedFile(root, file, parts);
    const inode = `${info.dev}:${info.ino}`;
    if (paths.has(file.toLowerCase()) || inodes.has(inode))
      throw new ConfigError(`duplicate sync path "${file}"`);
    paths.add(file.toLowerCase());
    inodes.add(inode);
    const bytes = await readFile(join(root, file));
    let body: unknown;
    if (ref.kind === 'dashboard') {
      try {
        body = parseDashboardYaml(bytes.toString('utf8'), `sync body "${file}"`);
      } catch (error) {
        throw error instanceof UsageError ? new ConfigError(error.message) : error;
      }
    } else {
      body = parse(bytes, file);
    }
    if (!object(body)) throw new ConfigError(`sync body "${file}" must be a mapping`);
    files.set(file, { bytes, body });
    entries.push({ ...ref, file });
  }
  /* eslint-enable no-await-in-loop */
  for (const owned of dirPaths) {
    for (const other of dirPaths) {
      if (
        owned !== other &&
        (insideDir(owned.parts, other.parts) || owned.dir.toLowerCase() === other.dir.toLowerCase())
      ) {
        throw new ConfigError(
          `sync directory "${owned.dir}" overlaps owned directory "${other.dir}"`
        );
      }
    }
    for (const file of paths) {
      const fileParts = file.toLowerCase().split('/');
      if (insideDir(fileParts, owned.parts)) {
        throw new ConfigError(`sync path "${file}" is inside owned directory "${owned.dir}"`);
      }
    }
    if (insideDir([manifestName], owned.parts)) {
      throw new ConfigError(`"${manifestName}" is inside owned directory "${owned.dir}"`);
    }
  }
  return {
    root,
    entries,
    files,
    dirs,
    manifest: raw,
    digest: inputDigest(raw, entries, files, dirs)
  };
}
