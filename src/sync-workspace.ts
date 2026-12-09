import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, win32 } from 'node:path';
import { componentDomainPattern, localManifest, type PresentManifest } from './components.ts';
import { configKinds, type ConfigKind } from './config-store.ts';
import { parseDashboardYaml } from './dashboard-body.ts';
import type { DashboardMeta } from './dashboards.ts';
import { ConfigError, ConflictError, UsageError } from './errors.ts';
import { parseHelperId } from './helpers.ts';
import { isNotFound } from './json-file.ts';
import { jsonBytes } from './state-files.ts';
import { isObject, sha256 } from './util.ts';

export const manifestName = 'hactl-sync.json';
export type Body = Record<string, unknown>;

export type SyncKind = ConfigKind | 'dashboard' | 'helper' | 'custom-component';
export const syncKinds: readonly SyncKind[] = [
  ...configKinds,
  'dashboard',
  'helper',
  'custom-component'
];
/** Per-kind adopt path templates: `{id}` expands to the sync ID. */
export type Layout = Partial<Record<SyncKind, string>>;

export interface Resource {
  readonly kind: SyncKind;
  readonly id: string;
}

export type Entry = Resource &
  (
    | { readonly file: string; readonly meta?: DashboardMeta }
    | { readonly dir: string }
    | { readonly delete: true }
  );
export type Fingerprint = string | null;

interface Captured {
  readonly bytes: Buffer;
  readonly body: Body;
}

interface CapturedDir {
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
  readonly layout?: Layout;
}

export const keyOf = ({ kind, id }: Resource) => `${kind}:${id}`;

export function resource(kind: unknown, id: unknown): Resource {
  if (
    !configKinds.some((known) => known === kind) &&
    kind !== 'dashboard' &&
    kind !== 'helper' &&
    kind !== 'custom-component'
  ) {
    throw new ConfigError(
      'sync kind must be automation, script, scene, dashboard, helper or custom-component'
    );
  }
  if (typeof id !== 'string' || !/^[a-z\d_.-]+$/i.test(id) || id === '.' || id === '..') {
    throw new ConfigError('sync IDs must use letters, digits, underscores, dots or hyphens');
  }
  if (kind === 'custom-component' && !componentDomainPattern.test(id)) {
    throw new ConfigError('custom-component sync IDs must be lowercase component domains');
  }
  if (kind === 'helper' && parseHelperId(id) === undefined) {
    throw new ConfigError('helper sync IDs must be <domain>.<id> for a known helper domain');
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

/** The path checks a sync kind applies to entry files: JSON, YAML or a directory. */
export function kindPath(kind: SyncKind, file: string): void {
  if (kind === 'dashboard') dashboardFile(file);
  else if (kind === 'custom-component') relativePath(file, 'directory');
  else components(file);
}

function parseLayout(value: unknown): Layout {
  if (!isObject(value)) {
    throw new ConfigError('sync layout must map sync kinds to path templates');
  }
  const layout: Record<string, string> = {};
  for (const [kind, template] of Object.entries(value)) {
    if (!syncKinds.includes(kind as SyncKind)) {
      throw new ConfigError(`sync layout kind "${kind}" is not a sync kind`);
    }
    if (
      typeof template !== 'string' ||
      (template.match(/\{id\}/g) ?? []).length !== 1 ||
      /[{}]/.test(template.replace('{id}', ''))
    ) {
      throw new ConfigError(
        `sync layout template for ${kind} must contain {id} exactly once: "${template}"`
      );
    }
    const sample = kind === 'helper' ? 'input_boolean.example' : 'example';
    try {
      kindPath(kind as SyncKind, template.replace('{id}', sample));
    } catch {
      throw new ConfigError(
        `sync layout template for ${kind} cannot yield a workspace path: "${template}"`
      );
    }
    layout[kind] = template;
  }
  return layout;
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

/** Like requireFreeFile, but also requires each existing parent to be a real directory. */
export async function requireFreePath(root: string, file: string): Promise<void> {
  let location = root;
  for (const part of relativePath(file, 'body').slice(0, -1)) {
    location = join(location, part);
    // eslint-disable-next-line no-await-in-loop -- Check each parent before traversing it.
    const info = await lstat(location).catch((error: unknown) => {
      if (isNotFound(error)) return undefined;
      throw error;
    });
    if (info !== undefined && !info.isDirectory()) {
      throw new ConfigError(
        `sync workspace path "${file}" is not a real directory path (symlinks are not allowed)`
      );
    }
  }
  const info = await lstat(join(root, file)).catch((error: unknown) => {
    if (!isNotFound(error)) throw error;
    return undefined;
  });
  if (info !== undefined) throw new ConflictError(`local file "${file}" already exists`);
}

export async function requireSameFile(root: string, file: string, expected: Buffer): Promise<void> {
  await checkedFile(root, file, relativePath(file, 'body'));
  if (!(await readFile(join(root, file))).equals(expected)) {
    throw new ConflictError('local body changed during sync export');
  }
}

export function manifestBytes(entries: readonly Entry[], layout?: Layout): Buffer {
  return jsonBytes(
    layout === undefined
      ? { version: 2, resources: entries }
      : { version: 2, layout, resources: entries }
  );
}

export function inputDigest(
  manifest: Buffer,
  entries: readonly Entry[],
  files: Workspace['files'],
  dirs: Workspace['dirs']
): string {
  return sha256(
    jsonBytes([
      sha256(manifest),
      ...entries.flatMap((entry) => {
        if ('file' in entry) return [sha256(files.get(entry.file)!.bytes)];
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
    !isObject(data) ||
    data['version'] !== 2 ||
    !Array.isArray(data['resources']) ||
    !Object.keys(data).every((key) => key === 'version' || key === 'layout' || key === 'resources')
  ) {
    throw new ConfigError(
      `${manifestName} must contain only version 2, a resources array and an optional layout`
    );
  }
  const layout = data['layout'] === undefined ? undefined : parseLayout(data['layout']);
  const keys = new Set<string>();
  const paths = new Set<string>();
  const inodes = new Set([`${manifest.dev}:${manifest.ino}`]);
  const entries: Entry[] = [];
  const files = new Map<string, Captured>();
  const dirs = new Map<string, CapturedDir>();
  const dirPaths: { readonly dir: string; readonly parts: string[] }[] = [];
  /* eslint-disable no-await-in-loop -- Bound IO and stop at the first invalid entry. */
  for (const item of data['resources'] as unknown[]) {
    const meta = isObject(item) ? item['meta'] : undefined;
    const expected = 3 + (meta !== undefined ? 1 : 0);
    if (!isObject(item) || Object.keys(item).length !== expected) {
      throw new ConfigError(
        'sync entries must contain only kind, id and file, dir or delete, plus meta for dashboards'
      );
    }
    const ref = resource(item['kind'], item['id']);
    const key = keyOf(ref);
    if (keys.has(key)) throw new ConfigError(`duplicate sync identity "${key}"`);
    keys.add(key);
    if (item['delete'] === true) {
      if (ref.kind === 'custom-component') {
        throw new ConfigError('custom-component tombstones are not supported');
      }
      if (meta !== undefined) throw new ConfigError('sync tombstones carry no meta');
      entries.push({ ...ref, delete: true });
      continue;
    }
    if (typeof item['dir'] === 'string') {
      if (ref.kind !== 'custom-component') {
        throw new ConfigError('only custom-component entries can own a directory');
      }
      const dir = item['dir'];
      const parts = relativePath(dir, 'directory');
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
    if (ref.kind === 'dashboard') {
      if (
        !isObject(meta) ||
        typeof meta['title'] !== 'string' ||
        !(typeof meta['icon'] === 'string' || meta['icon'] === null) ||
        typeof meta['sidebar'] !== 'boolean' ||
        typeof meta['requireAdmin'] !== 'boolean' ||
        Object.keys(meta).length !== 4
      ) {
        throw new ConfigError(
          'dashboard entries require a meta block of only title, icon, sidebar and requireAdmin'
        );
      }
    } else if (meta !== undefined) {
      throw new ConfigError(`sync meta only applies to dashboard entries`);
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
    if (!isObject(body)) throw new ConfigError(`sync body "${file}" must be a mapping`);
    if (ref.kind === 'helper' && Object.hasOwn(body, 'id')) {
      throw new ConfigError(`helper bodies carry no id; "${file}" sets ${ref.id}`);
    }
    files.set(file, { bytes, body });
    entries.push(
      ref.kind === 'dashboard'
        ? { ...ref, file, meta: meta as unknown as DashboardMeta }
        : { ...ref, file }
    );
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
    digest: inputDigest(raw, entries, files, dirs),
    ...(layout === undefined ? {} : { layout })
  };
}
