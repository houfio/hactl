import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { HactlContext } from './context.ts';
import type { ContextDefinition } from './contexts.ts';
import { ConfigError } from './errors.ts';
import { isNotFound } from './json-file.ts';
import { stateFolder } from './paths.ts';
import type { Fingerprint, Resource } from './sync-workspace.ts';
import { isObject, sha256 } from './util.ts';

export interface Target {
  readonly context: string;
  readonly url: string;
}

interface EnrolledRoute {
  readonly ssh: string | null;
  readonly install: ContextDefinition['install'];
  configRoot?: string;
}

export interface Enrollment extends Target {
  readonly version: 1;
  readonly root: string;
  readonly id: string;
  readonly revision: string;
  readonly baseline: Record<string, Fingerprint>;
  readonly route?: EnrolledRoute;
}

export interface Intent {
  readonly version: 1;
  readonly resource: Resource;
  readonly result: string;
  readonly value?: Fingerprint;
  /** A file or component directory the export removed locally. */
  readonly absentPath?: string;
  /** Forget the baseline instead of recording a value (entry removal). */
  readonly forget?: true;
}

export type Outcome =
  | 'unchanged'
  | 'local-only'
  | 'HA-only'
  | 'converged'
  | 'divergent'
  | 'unavailable';
export type Operation = 'create' | 'update' | 'delete';

export interface PlanItem extends Resource {
  readonly outcome: Outcome;
  readonly expected: Fingerprint | 'unavailable';
  readonly desired: Fingerprint;
  readonly operation?: Operation;
  readonly blocked?: boolean;
  readonly pruned?: true;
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
  restartRequired?: true;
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
const hash = (value: string) => sha256(Buffer.from(value));
export const enrollmentPath = (folder: string, root: string) =>
  join(folder, 'workspaces', `${hash(root)}.json`);
export const intentPath = (folder: string, id: string) => join(folder, 'intents', `${id}.json`);
export const planPath = (folder: string, id: string) => join(folder, 'plans', `${id}.json`);
export const journalPath = (folder: string, id: string) => join(folder, 'journals', `${id}.json`);
export const preimagePath = (folder: string, id: string, index: number) =>
  join(folder, 'preimages', id, `${index}.json`);
export const preimageDirPath = (folder: string, id: string, index: number) =>
  join(folder, 'preimages', id, `${index}`);
export const workspaceLock = (root: string) => `workspace-${hash(root)}`;
export const targetLock = (target: Target) => `target-${hash(target.url)}`;

export function privateId(id: string): string {
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(id)) {
    throw new ConfigError('expected a sync plan or journal ID');
  }
  return id;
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
  if (!isObject(data) || data['version'] !== 1)
    throw new ConfigError('unsupported private sync state');
  return data as T;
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
