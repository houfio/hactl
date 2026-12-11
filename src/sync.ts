import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { resolveActiveContext } from './active.ts';
import {
  adapters,
  commitPlan,
  planApply,
  previewPlan,
  type ApplyEnv,
  type ApplyPlan
} from './apply.ts';
import { liveReferences, type ReferenceSets } from './commands/config-refs.ts';
import {
  componentBytesManifest,
  componentDomainPattern,
  componentScope,
  fetchComponentTree,
  localManifest,
  manifestHash,
  remoteManifest,
  writeComponentTree
} from './components.ts';
import { printJson, type HactlContext } from './context.ts';
import { ConfigError, ConflictError, NotFoundError, UsageError } from './errors.ts';
import { withHa } from './ha.ts';
import { parseHelperId } from './helpers.ts';
import { parseYamlMapping } from './input.ts';
import { isNotFound, writeJsonFile } from './json-file.ts';
import { scrubBytes, scrubText } from './secret.ts';
import { errorMessage } from './util.ts';
import type { HaSession } from './ws.ts';

const syncKinds = ['automation', 'script', 'scene', 'helper', 'dashboard', 'component'] as const;

export type SyncKind = (typeof syncKinds)[number];

export const isSyncKind = (kind: string): kind is SyncKind =>
  (syncKinds as readonly string[]).includes(kind);

const folders: Record<SyncKind, string> = {
  automation: 'automations',
  script: 'scripts',
  scene: 'scenes',
  helper: 'helpers',
  dashboard: 'dashboards',
  component: 'custom_components'
};

/** Creates and updates run in this order, deletes in reverse. */
const writeOrder: readonly SyncKind[] = [
  'helper',
  'script',
  'scene',
  'automation',
  'dashboard',
  'component'
];

const lockName = 'hactl-lock.json';

type SyncLock = Partial<Record<SyncKind, string[]>>;

const itemPath = (kind: SyncKind, id: string): string =>
  kind === 'component' ? `${folders.component}/${id}` : `${folders[kind]}/${id}.yaml`;

/** Reads `hactl-lock.json`; a missing file means nothing is managed. */
async function readLock(root: string): Promise<SyncLock> {
  let raw: string;
  try {
    raw = await readFile(join(root, lockName), 'utf8');
  } catch (exc) {
    if (isNotFound(exc)) {
      return {};
    }
    throw exc;
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new ConfigError(`${lockName} is not valid JSON`);
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new ConfigError(`${lockName} must be an object mapping sync kinds to id lists`);
  }
  const lock: SyncLock = {};
  for (const [kind, ids] of Object.entries(data)) {
    if (!isSyncKind(kind)) {
      throw new ConfigError(`${lockName} has unknown kind "${kind}"`);
    }
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
      throw new ConfigError(`${lockName} "${kind}" is not a list of id strings`);
    }
    if (new Set(ids).size !== ids.length) {
      throw new ConfigError(`${lockName} "${kind}" has duplicate ids`);
    }
    lock[kind] = ids;
  }
  return lock;
}

/** Writes the lock with only non-empty kinds, in spec order, ids sorted. */
async function writeLock(root: string, lock: SyncLock): Promise<void> {
  const data: Record<string, string[]> = {};
  for (const kind of syncKinds) {
    const ids = lock[kind];
    if (ids !== undefined && ids.length > 0) {
      data[kind] = [...ids].sort();
    }
  }
  await writeJsonFile(join(root, lockName), data, 0o666);
}

interface WorkspaceItem {
  readonly kind: SyncKind;
  readonly id: string;
  readonly path: string;
}

const genericId = /^[a-z0-9_.-]+$/i;

/** Validates that a file stem or directory name is a usable item id. */
function validId(kind: SyncKind, name: string): boolean {
  if (kind === 'helper') {
    return parseHelperId(name) !== undefined;
  }
  if (kind === 'component') {
    return componentDomainPattern.test(name);
  }
  return name !== '.' && name !== '..' && genericId.test(name);
}

/**
 * Finds the managed candidates under the six kind folders. Anything else in the
 * workspace is ignored; a wrong entry inside a kind folder is config_error.
 */
/* eslint-disable no-await-in-loop -- Entries are checked in sorted order so the first bad one is named. */
async function scanWorkspace(root: string): Promise<WorkspaceItem[]> {
  const items: WorkspaceItem[] = [];
  for (const kind of syncKinds) {
    const dir = join(root, folders[kind]);
    const folder = await lstat(dir).catch((exc: unknown) => {
      if (isNotFound(exc)) {
        return undefined;
      }
      throw exc;
    });
    if (folder === undefined) {
      continue;
    }
    if (!folder.isDirectory() || folder.isSymbolicLink()) {
      throw new ConfigError(`"${folders[kind]}" is not a directory in this workspace`);
    }
    for (const name of (await readdir(dir)).sort()) {
      const path = join(dir, name);
      const entry = await lstat(path);
      const label = `${folders[kind]}/${name}`;
      if (kind === 'component') {
        if (!entry.isDirectory() || entry.isSymbolicLink() || !validId(kind, name)) {
          throw new ConfigError(
            `"${label}" is not a component directory: custom_components holds only <domain>/ directories`
          );
        }
        items.push({ kind, id: name, path });
      } else {
        if (!entry.isFile() || entry.isSymbolicLink() || !name.endsWith('.yaml')) {
          throw new ConfigError(`"${label}" is not a <id>.yaml file`);
        }
        const id = name.slice(0, -'.yaml'.length);
        if (!validId(kind, id)) {
          throw new ConfigError(`"${label}" does not name a valid ${kind} id`);
        }
        items.push({ kind, id, path });
      }
    }
  }
  return items;
}
/* eslint-enable no-await-in-loop */

/** Pulls one live item into the workspace. Returns 'gone' when HA confirms it absent. */
async function pullItem(
  env: ApplyEnv,
  root: string,
  kind: SyncKind,
  id: string
): Promise<'pull' | 'gone'> {
  const { context, active } = env;
  if (kind === 'component') {
    const scope = componentScope(active.context);
    const manifest = await remoteManifest(context.ssh, scope, id);
    if (manifest.absent) {
      return 'gone';
    }
    const entries = await fetchComponentTree(context.ssh, scope, id);
    if (manifestHash(componentBytesManifest(entries)) !== manifest.hash) {
      throw new ConflictError(`component "${id}" changed while it was being exported`);
    }
    const files = entries.map((entry) => ({
      path: entry.path,
      bytes: scrubBytes(entry.bytes, active.token)
    }));
    await assertFolder(root, kind);
    await writeComponentTree(
      join(root, folders.component, id),
      new Map(files.map((entry) => [entry.path, entry.bytes])),
      manifestHash(componentBytesManifest(files)),
      'replace'
    );
    return 'pull';
  }
  const adapter = adapters[kind];
  const live = await adapter.readLive(env, id);
  if (live.absent) {
    return 'gone';
  }
  if (live.readOnly !== undefined) {
    throw new ConflictError(`${kind} "${id}" is ${live.readOnly} and cannot be synced`);
  }
  const dir = await assertFolder(root, kind);
  const file = join(dir, `${id}.yaml`);
  await mkdir(dir, { recursive: true });
  await writeFile(file, scrubText(stringify(live.form, { lineWidth: 0 }), active.token));
  return 'pull';
}

/** The kind folder, refusing a symlink or file that would redirect writes outside it. */
async function assertFolder(root: string, kind: SyncKind): Promise<string> {
  const dir = join(root, folders[kind]);
  const stat = await lstat(dir).catch((exc: unknown) => {
    if (isNotFound(exc)) {
      return undefined;
    }
    throw exc;
  });
  if (stat !== undefined && (stat.isSymbolicLink() || !stat.isDirectory())) {
    throw new ConfigError(`"${folders[kind]}" is not a directory in this workspace`);
  }
  return dir;
}

/** `sync pull <kind> <id>` pulls one item; without arguments it refreshes the whole lock. */
export async function syncPull(
  context: HactlContext,
  kind: SyncKind | undefined,
  id: string | undefined
): Promise<void> {
  const root = context.cwd;
  const lock = await readLock(root);
  const targets =
    kind === undefined
      ? syncKinds.flatMap((k) => (lock[k] ?? []).map((item) => ({ kind: k, id: item })))
      : [{ kind, id: id! }];
  if (kind !== undefined) {
    adapters[kind].checkId(id!);
  }
  const active = await resolveActiveContext(context);
  const needsSession = targets.some(
    (target) => target.kind === 'helper' || target.kind === 'dashboard'
  );
  const pulled: { kind: SyncKind; id: string }[] = [];
  const removed: { kind: SyncKind; id: string }[] = [];
  const run = async (session?: HaSession): Promise<void> => {
    const env: ApplyEnv = { context, active, ...(session === undefined ? {} : { session }) };
    /* eslint-disable no-await-in-loop -- Pulls run in lock order; the first read failure stops the command. */
    for (const target of targets) {
      const result = await pullItem(env, root, target.kind, target.id);
      if (result === 'gone') {
        if (kind !== undefined) {
          throw (
            adapters[target.kind].absentError?.(target.id) ??
            new NotFoundError(`${target.kind} "${target.id}" does not exist`)
          );
        }
        await rm(join(root, itemPath(target.kind, target.id)), { recursive: true, force: true });
        lock[target.kind] = (lock[target.kind] ?? []).filter((item) => item !== target.id);
        removed.push(target);
      } else {
        if (!(lock[target.kind] ?? []).includes(target.id)) {
          lock[target.kind] = [...(lock[target.kind] ?? []), target.id];
        }
        pulled.push(target);
      }
    }
    /* eslint-enable no-await-in-loop */
    await writeLock(root, lock);
  };
  if (needsSession) {
    await withHa(context, ({ session }) => run(session), active);
  } else {
    await run();
  }
  if (kind === undefined) {
    printJson(context, { pulled, removed });
  } else {
    printJson(context, { kind, id, path: itemPath(kind, id!) });
  }
}

/** The parsed workspace input for one op: a YAML mapping, or the component's dir + manifest. */
async function readSyncInput(item: WorkspaceItem): Promise<unknown> {
  if (item.kind === 'component') {
    try {
      const manifest = await localManifest(item.path);
      if (manifest.absent) {
        throw new ConfigError(`"custom_components/${item.id}" does not exist`);
      }
      return { dir: item.path, manifest };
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
    return parseYamlMapping(text, `"${itemPath(item.kind, item.id)}"`);
  } catch (exc) {
    if (exc instanceof UsageError) {
      throw new ConfigError(exc.message);
    }
    throw exc;
  }
}

interface PlannedOp {
  readonly kind: SyncKind;
  readonly id: string;
  readonly remove: boolean;
  /** A delete whose live read already confirmed absence; just unlocks. */
  readonly alreadyGone?: boolean;
}

/** `sync push`: plans one apply per workspace file or orphaned lock id and writes in order. */
export async function syncPush(
  context: HactlContext,
  flags: { readonly dryRun?: boolean; readonly allowUnknownRefs?: boolean }
): Promise<void> {
  const root = context.cwd;
  const items = await scanWorkspace(root);
  const lock = await readLock(root);

  const present = new Set(items.map((item) => `${item.kind}:${item.id}`));
  const ops: PlannedOp[] = [];
  /* eslint-disable no-await-in-loop -- File parse errors surface in scan order. */
  const inputs = new Map<PlannedOp, unknown>();
  for (const item of items) {
    const op: PlannedOp = { kind: item.kind, id: item.id, remove: false };
    inputs.set(op, await readSyncInput(item));
    ops.push(op);
  }
  /* eslint-enable no-await-in-loop */
  for (const kind of syncKinds) {
    for (const id of lock[kind] ?? []) {
      if (!present.has(`${kind}:${id}`)) {
        ops.push({ kind, id, remove: true });
      }
    }
  }

  const active = await resolveActiveContext(context);
  const needsSession = ops.some(
    (op) =>
      adapters[op.kind].session === 'always' ||
      (op.remove && adapters[op.kind].session === 'delete')
  );

  const run = async (session?: HaSession): Promise<void> => {
    const env: ApplyEnv = { context, active, ...(session === undefined ? {} : { session }) };
    // Prefetch references once; helpers and scripts in the workspace will exist
    // after the push, so their entity ids count as known.
    let refSets: ReferenceSets | undefined;
    if (session !== undefined && ops.some((op) => !op.remove)) {
      const live = await liveReferences(session);
      const entity = new Set(live.entity);
      for (const op of ops) {
        if (!op.remove && op.kind === 'helper') {
          entity.add(op.id);
        }
        if (!op.remove && op.kind === 'script') {
          entity.add(`script.${op.id}`);
        }
      }
      refSets = { ...live, entity };
    }

    /* eslint-disable no-await-in-loop -- Preflight reads run in scan order. */
    const planned: { op: PlannedOp; plan?: ApplyPlan }[] = [];
    for (const op of ops) {
      const adapter = adapters[op.kind];
      if (op.remove) {
        const live = await adapter.readLive(env, op.id);
        if (live.absent) {
          planned.push({ op: { ...op, alreadyGone: true } });
          continue;
        }
      }
      planned.push({
        op,
        plan: await planApply(env, adapter, op.remove, op.id, inputs.get(op), refSets)
      });
    }
    /* eslint-enable no-await-in-loop */

    const rank = (kind: SyncKind) => writeOrder.indexOf(kind);
    const ordered = [
      ...planned
        .filter((entry) => !entry.op.remove)
        .sort((a, b) => rank(a.op.kind) - rank(b.op.kind)),
      ...planned
        .filter((entry) => entry.op.remove)
        .sort((a, b) => rank(b.op.kind) - rank(a.op.kind))
    ];

    if (flags.dryRun === true) {
      const previews: unknown[] = [];
      /* eslint-disable no-await-in-loop -- Previews print in write order. */
      for (const { op, plan } of ordered) {
        if (plan !== undefined && plan.operation !== 'noop' && op.alreadyGone !== true) {
          previews.push(await previewPlan(env, plan));
        }
      }
      /* eslint-enable no-await-in-loop */
      printJson(context, previews);
      return;
    }

    if (flags.allowUnknownRefs !== true) {
      for (const { plan } of planned) {
        const ref = plan?.issues[0];
        if (ref !== undefined) {
          throw new NotFoundError(
            `${ref.kind} "${ref.id}" referenced at ${ref.path} does not exist`,
            'Pass --allow-unknown-refs to write it anyway.'
          );
        }
      }
    }

    const operations: { kind: SyncKind; id: string; operation: string }[] = [];
    let restartRequired = false;
    /* eslint-disable no-await-in-loop -- Writes run one at a time in dependency order, stopping at the first failure. */
    for (const { op, plan } of ordered) {
      try {
        if (op.alreadyGone === true) {
          lock[op.kind] = (lock[op.kind] ?? []).filter((item) => item !== op.id);
        } else if (plan !== undefined && plan.operation !== 'noop') {
          const { id: writtenId, extras } = await commitPlan(env, plan);
          if (extras['restartRequired'] === true) {
            restartRequired = true;
          }
          operations.push({ kind: op.kind, id: writtenId, operation: plan.operation });
          if (plan.operation === 'delete') {
            lock[op.kind] = (lock[op.kind] ?? []).filter((item) => item !== op.id);
          } else if (!(lock[op.kind] ?? []).includes(writtenId)) {
            lock[op.kind] = [...(lock[op.kind] ?? []), writtenId];
          }
        } else if (!(lock[op.kind] ?? []).includes(op.id)) {
          // A file matching HA exactly is a takeover even when it is a no-op.
          lock[op.kind] = [...(lock[op.kind] ?? []), op.id];
        }
        await writeLock(root, lock);
      } catch (error) {
        if (error instanceof Error) {
          error.message = `sync push failed at ${op.kind} "${op.id}" after ${operations.length} completed operation(s): ${error.message}`;
        }
        throw error;
      }
    }
    /* eslint-enable no-await-in-loop */
    printJson(context, { operations, restartRequired });
  };

  if (needsSession) {
    await withHa(context, ({ session }) => run(session), active);
  } else {
    await run();
  }
}
