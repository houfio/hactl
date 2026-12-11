import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildCommand, buildRouteMap } from '@stricli/core';
import { Document, Scalar, parse, visit } from 'yaml';
import {
  commitPlan,
  planApply,
  previewPlan,
  type ApplyEnv,
  type ApplyPlan
} from '../apply/apply.ts';
import { parseYamlMapping } from '../apply/input.ts';
import { liveReferences, type ReferenceSets } from '../apply/refs.ts';
import { type HactlContext, printJson } from '../cli/context.ts';
import { UsageError, ConfigError, ConflictError, NotFoundError } from '../cli/errors.ts';
import { errorMessage } from '../cli/util.ts';
import {
  componentBytesManifest,
  componentDomainPattern,
  componentScope,
  fetchComponentTree,
  localManifest,
  manifestHash,
  remoteManifest,
  writeComponentTree
} from '../concepts/component.ts';
import { parseHelperId } from '../concepts/helper.ts';
import {
  adapters,
  isSyncKind,
  syncFolders,
  syncKinds,
  syncWriteOrder,
  type SyncKind
} from '../concepts/index.ts';
import { withHa } from '../ha/http.ts';
import { requireSshTarget } from '../ha/ssh.ts';
import type { HaSession } from '../ha/websocket.ts';
import { resolveActiveContext } from '../local/active.ts';
import { isNotFound, writeJsonFile } from '../local/json-file.ts';
import { scrubBytes, scrubText } from '../local/secret.ts';
const parseKind = (input: string): SyncKind => {
  if (!isSyncKind(input)) {
    throw new UsageError(
      `<kind> must be automation, script, scene, helper, dashboard or component, not "${input}"`
    );
  }
  return input;
};

const layout = `The workspace is the current directory: \`automations/<id>.yaml\`,
\`scripts/<id>.yaml\`, \`scenes/<id>.yaml\`, \`helpers/<domain>.<id>.yaml\`,
\`dashboards/<url-path>.yaml\` and \`custom_components/<domain>/\` (mirrored
exactly). Each file holds what \`hactl apply --file\` accepts for its kind, and
storage configs cannot use \`!secret\`, so pulled files may hold credentials
such as webhook IDs. Everything else — including \`hactl-lock.json\`, which lists
the managed IDs per kind — is ignored; remove an ID from the lock by hand to
stop managing it. Committing a \`.hactl.json\` ("context") in the workspace pins
the target context for every clone.`;

const pullCommand = buildCommand<Record<string, never>, [SyncKind?, string?], HactlContext>({
  docs: {
    brief: 'Write live items into the workspace and lock them',
    fullDescription: `Write live items into the workspace and lock them

${layout}

With <kind> <id>, writes the live item's file form to its workspace path
(replacing an existing file, or mirroring the live tree for a component) and
adds the ID to hactl-lock.json. An item \`hactl get\` cannot read in file form,
such as a YAML-defined automation, fails as \`get\` does and writes nothing.
Every string scalar a YAML 1.1 or 1.2 parser would resolve to anything but
that string — a number, boolean, null or date — is written double-quoted.
Without arguments, refreshes every locked ID and removes the file and lock
entry of any ID HA no longer has. Pull changes only this machine — it never
writes to Home Assistant and never invokes Git.

  hactl sync pull
  hactl sync pull automation evening_lights`
  },
  parameters: {
    flags: {},
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'Kind: automation, script, scene, helper, dashboard or component',
          placeholder: 'kind',
          parse: parseKind,
          optional: true
        },
        { brief: 'Item id', placeholder: 'id', parse: String, optional: true }
      ]
    }
  },
  async func(this: HactlContext, _flags, kind, id) {
    if ((kind === undefined) !== (id === undefined)) {
      throw new UsageError('sync pull takes both <kind> and <id>, or neither');
    }
    await syncPull(this, kind, id);
  }
});

const pushCommand = buildCommand<
  { dryRun?: boolean; allowUnknownRefs?: boolean },
  [],
  HactlContext
>({
  docs: {
    brief: 'Apply the workspace to Home Assistant in dependency order',
    fullDescription: `Apply the workspace to Home Assistant in dependency order

${layout}

Plans one \`hactl apply\` per file or lock entry: a locked file is an update or
no-op, an unlocked file is a create (an update taking ownership when HA already
has that ID), and a locked ID without a file is a delete. IDs neither locked
nor present as files are never read or changed.

Before writing, every file is parsed and every pre-write check runs — including
references, where helpers and scripts the same push creates count as known.
Creates and updates run in the order helpers, scripts, scenes, automations,
dashboards, components; deletes in reverse. Each operation is a verified apply
and the lock is rewritten after each one, so a stopped push can be rerun.
The first failure stops the push, naming the item and how many operations
completed. On success prints { "operations", "restartRequired" }: one
{ "kind", "id", "operation" } per write and restartRequired when a component
changed — push never reloads, checks the configuration or restarts HA.

The workspace is the source of truth: push overwrites HA-side edits made since
the last pull without detecting them. Before pushing, run \`hactl sync pull\`,
inspect \`git diff\`, then \`hactl sync push --dry-run\`.

--dry-run writes nothing — not HA, the workspace or the lock — and prints the
planned non-noop operations as a JSON array of
{ "kind", "id", "operation", "diff", "issues" }, as \`hactl apply --dry-run\`
reports them.

  hactl sync push
  hactl sync push --dry-run`
  },
  parameters: {
    flags: {
      dryRun: {
        kind: 'boolean',
        optional: true,
        brief: 'Print the planned operations without writing'
      },
      allowUnknownRefs: {
        kind: 'boolean',
        optional: true,
        brief: 'Write even when a referenced id does not exist'
      }
    },
    positional: { kind: 'tuple', parameters: [] }
  },
  async func(this: HactlContext, flags) {
    await syncPush(this, flags);
  }
});

export const syncRoutes = buildRouteMap({
  routes: { pull: pullCommand, push: pushCommand },
  docs: {
    brief: 'Keep workspace files and Home Assistant items in sync',
    fullDescription: `Keep workspace files and Home Assistant items in sync

${layout}

\`hactl sync pull\` writes live items into the workspace and locks them;
\`hactl sync push\` applies the workspace to Home Assistant. hactl keeps no
state outside the workspace, never invokes Git and never reloads or restarts:
the files, the lock and Home Assistant are all there is.

  hactl sync pull automation evening_lights
  hactl sync pull
  hactl sync push --dry-run
  hactl sync push`
  }
});

const lockName = 'hactl-lock.json';

type SyncLock = Partial<Record<SyncKind, string[]>>;

const itemPath = (kind: SyncKind, id: string): string =>
  kind === 'component' ? `${syncFolders['component']!}/${id}` : `${syncFolders[kind]!}/${id}.yaml`;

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
    const dir = join(root, syncFolders[kind]!);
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
      throw new ConfigError(`"${syncFolders[kind]!}" is not a directory in this workspace`);
    }
    for (const name of (await readdir(dir)).sort()) {
      const path = join(dir, name);
      const entry = await lstat(path);
      const label = `${syncFolders[kind]!}/${name}`;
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
      join(root, syncFolders['component']!, id),
      new Map(files.map((entry) => [entry.path, entry.bytes])),
      manifestHash(componentBytesManifest(files)),
      'replace'
    );
    return 'pull';
  }
  const adapter = adapters[kind]!;
  const live = await adapter.read(env, id);
  if (live.absent) {
    return 'gone';
  }
  if (live.readOnly !== undefined) {
    throw new ConflictError(`${kind} "${id}" is ${live.readOnly} and cannot be synced`);
  }
  const dir = await assertFolder(root, kind);
  const file = join(dir, `${id}.yaml`);
  await mkdir(dir, { recursive: true });
  await writeFile(file, scrubText(serializeForm(live.form), active.token));
  return 'pull';
}

/** Whether YAML 1.1 or 1.2 reads the string as another value; silent as `parse` warns on `!foo`. */
function ambiguousString(value: string): boolean {
  try {
    return (
      parse(value, { version: '1.1', logLevel: 'silent' }) !== value ||
      parse(value, { logLevel: 'silent' }) !== value
    );
  } catch {
    return true;
  }
}

/** File text with ambiguous single-line strings double-quoted. */
function serializeForm(form: unknown): string {
  const doc = new Document(form);
  visit(doc, {
    Scalar: (_key, node) => {
      if (
        typeof node.value === 'string' &&
        !node.value.includes('\n') &&
        ambiguousString(node.value)
      ) {
        node.type = Scalar.QUOTE_DOUBLE;
      }
    }
  });
  return doc.toString({ lineWidth: 0 });
}

/** The kind folder, refusing a symlink or file that would redirect writes outside it. */
async function assertFolder(root: string, kind: SyncKind): Promise<string> {
  const dir = join(root, syncFolders[kind]!);
  const stat = await lstat(dir).catch((exc: unknown) => {
    if (isNotFound(exc)) {
      return undefined;
    }
    throw exc;
  });
  if (stat !== undefined && (stat.isSymbolicLink() || !stat.isDirectory())) {
    throw new ConfigError(`"${syncFolders[kind]!}" is not a directory in this workspace`);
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
    adapters[kind]!.checkId(id!);
  }
  const active = await resolveActiveContext(context);
  if (targets.some((target) => adapters[target.kind]!.usesSsh === true)) {
    requireSshTarget(active.context);
  }
  const pulled: { kind: SyncKind; id: string }[] = [];
  const removed: { kind: SyncKind; id: string }[] = [];
  const run = async ({ session }: { session: HaSession }): Promise<void> => {
    const env: ApplyEnv = { context, active, session };
    /* eslint-disable no-await-in-loop -- Pulls run in lock order; the first read failure stops the command. */
    for (const target of targets) {
      const result = await pullItem(env, root, target.kind, target.id);
      if (result === 'gone') {
        if (kind !== undefined) {
          throw new NotFoundError(`${target.kind} "${target.id}" does not exist`);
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
  await withHa(context, run, active);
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
  if (ops.some((op) => adapters[op.kind]!.usesSsh === true)) {
    requireSshTarget(active.context);
  }

  const run = async ({ session }: { session: HaSession }): Promise<void> => {
    const env: ApplyEnv = { context, active, session };
    // Prefetch references once; helpers and scripts in the workspace will exist
    // after the push, so their entity ids count as known.
    let refSets: ReferenceSets | undefined;
    if (ops.some((op) => !op.remove)) {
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
      const adapter = adapters[op.kind]!;
      if (op.remove) {
        const live = await adapter.read(env, op.id);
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

    const rank = (kind: SyncKind) => syncWriteOrder.indexOf(kind);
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

  await withHa(context, run, active);
}
