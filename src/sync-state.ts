import { randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { HactlContext } from './context.ts';
import { ConfigError, ConflictError } from './errors.ts';
import { isNotFound } from './json-file.ts';
import { stateFolder } from './paths.ts';
import { bytesHash, jsonBytes, object, type Fingerprint, type Resource } from './sync-workspace.ts';

export interface Target {
  readonly context: string;
  readonly url: string;
}

export interface Enrollment extends Target {
  readonly version: 1;
  readonly root: string;
  readonly id: string;
  readonly revision: string;
  readonly baseline: Record<string, Fingerprint>;
}

export interface Intent {
  readonly version: 1;
  readonly resource: Resource;
  readonly result: string;
  readonly value: Fingerprint;
  readonly absentFile?: string;
}

export type Outcome =
  | 'unchanged'
  | 'local-only'
  | 'HA-only'
  | 'converged'
  | 'divergent'
  | 'unavailable';
export type Operation = 'create' | 'update' | 'delete';
export type Exact = Fingerprint;

export interface PlanItem extends Resource {
  readonly outcome: Outcome;
  readonly expected: Exact | 'unavailable';
  readonly desired: Fingerprint;
  readonly operation?: Operation;
  readonly blocked?: boolean;
}

export interface Plan extends Target {
  readonly version: 1;
  readonly normalization: 1;
  readonly id: string;
  readonly enrollment: string;
  readonly input: string;
  readonly baseline: string;
  readonly items: readonly PlanItem[];
}

export interface JournalOperation extends Resource {
  readonly operation: Operation;
  readonly desired: Fingerprint;
  outcome: 'unattempted' | 'in-flight' | 'verified' | 'failed' | 'unknown';
}

export interface Journal extends Target {
  readonly version: 1;
  readonly id: string;
  readonly planId: string;
  readonly enrollment: string;
  phase: 'preflight' | 'refused' | 'applying' | 'halted' | 'completed';
  needsReconciliation?: true;
  readonly operations: JournalOperation[];
}

export const syncFolder = (context: HactlContext) =>
  join(stateFolder(context.env, context.homedir), 'sync');
const hash = (value: string) => bytesHash(Buffer.from(value));
export const enrollmentPath = (folder: string, root: string) =>
  join(folder, 'workspaces', `${hash(root)}.json`);
export const intentPath = (folder: string, id: string) => join(folder, 'intents', `${id}.json`);
export const planPath = (folder: string, id: string) => join(folder, 'plans', `${id}.json`);
export const journalPath = (folder: string, id: string) => join(folder, 'journals', `${id}.json`);
export const preimagePath = (folder: string, id: string, index: number) =>
  join(folder, 'preimages', id, `${index}.json`);
export const workspaceLock = (root: string) => `workspace-${hash(root)}`;
export const targetLock = (target: Target) => `target-${hash(target.url)}`;

export function privateId(id: string): string {
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(id)) {
    throw new ConfigError('expected a sync plan or journal ID');
  }
  return id;
}

async function syncDir(directory: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function privateDir(directory: string): Promise<void> {
  const firstCreated = await mkdir(directory, { mode: 0o700, recursive: true });
  if (firstCreated === undefined) return;
  for (let parent = dirname(directory); ; parent = dirname(parent)) {
    // eslint-disable-next-line no-await-in-loop -- Flush directory entries from child to parent.
    await syncDir(parent);
    if (parent === dirname(firstCreated)) break;
  }
}

export async function replaceBytes(path: string, bytes: Buffer, create = false): Promise<void> {
  const dir = dirname(path);
  const temp = join(dir, `.hactl-sync-${randomUUID()}.tmp`);
  try {
    const handle = await open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (create) await link(temp, path);
    else await rename(temp, path);
    await syncDir(dir);
  } finally {
    await rm(temp, { force: true });
  }
}

export async function save(path: string, data: unknown): Promise<void> {
  await privateDir(dirname(path));
  await replaceBytes(path, jsonBytes(data));
}

export async function remove(path: string): Promise<void> {
  await rm(path, { force: true });
  await syncDir(dirname(path));
}

export async function load<T>(path: string): Promise<T | undefined> {
  const raw = await readFile(path, 'utf8').catch((error: unknown) => {
    if (!isNotFound(error)) throw error;
    return undefined;
  });
  if (raw === undefined) return undefined;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ConfigError('invalid JSON in private sync state');
  }
  if (!object(data) || data['version'] !== 1)
    throw new ConfigError('unsupported private sync state');
  return data as T;
}

function livePid(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    return true;
  }
}

export async function locked<T>(folder: string, key: string, run: () => Promise<T>): Promise<T> {
  const dir = join(folder, 'locks', key);
  await privateDir(dir);
  const name = `${process.pid}-${randomUUID()}`;
  const path = join(dir, name);
  // Publish before inspecting contenders: concurrent acquirers can both refuse, never both win.
  await mkdir(path, { mode: 0o700 });
  try {
    for (const other of await readdir(dir)) {
      if (other === name) continue;
      const pid = Number(other.split('-')[0]);
      if (Number.isSafeInteger(pid) && pid > 0 && !livePid(pid)) continue;
      throw new ConflictError('another sync operation holds this workspace or target lock');
    }
    return await run();
  } finally {
    await rm(path, { recursive: true, force: true });
  }
}

export async function enrollmentJournals(folder: string, id: string): Promise<Journal[]> {
  const dir = join(folder, 'journals');
  const files = await readdir(dir).catch((error: unknown) => {
    if (!isNotFound(error)) throw error;
    return [];
  });
  const journals = await Promise.all(
    files.filter((file) => file.endsWith('.json')).map((file) => load<Journal>(join(dir, file)))
  );
  return journals.filter(
    (journal): journal is Journal =>
      journal?.enrollment === id &&
      (['preflight', 'applying'].includes(journal.phase) || journal.needsReconciliation === true)
  );
}
