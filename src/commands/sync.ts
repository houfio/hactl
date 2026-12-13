import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildCommand, buildRouteMap } from '@stricli/core';
import { Document, Scalar, parse, visit } from 'yaml';
import {
  commitPlan,
  invalidConfigError,
  planApply,
  previewPlan,
  type ApplyPlan
} from '../apply/apply.ts';
import { parseYamlMapping } from '../apply/input.ts';
import { liveReferences, type ReferenceSets } from '../apply/refs.ts';
import { configHash } from '../apply/store.ts';
import type { LiveRead, PresentLive } from '../apply/types.ts';
import { type HactlContext, printJson } from '../cli/context.ts';
import { UsageError, ConfigError, ConflictError, NotFoundError } from '../cli/errors.ts';
import { errorMessage, joinAnd, joinOr, wrapText } from '../cli/util.ts';
import { withHa, type Ha } from '../ha/http.ts';
import { requireSshTarget } from '../ha/ssh.ts';
import {
  isSyncKind,
  syncKind,
  syncKinds,
  syncWriteOrder,
  type Syncable,
  type SyncKind
} from '../kinds/index.ts';
import type { GetEnv, PullOutcome, WriteEnv } from '../kinds/kind.ts';
import { resolveActiveContext } from '../local/active.ts';
import { isNotFound, writeJsonFile } from '../local/json-file.ts';
import { scrubText } from '../local/secret.ts';

const kindNames = joinOr(syncKinds);

const parseKind = (input: string): SyncKind => {
  if (!isSyncKind(input)) {
    throw new UsageError(`<kind> must be ${kindNames}, not "${input}"`);
  }
  return input;
};

const layoutItems = syncKinds.map((name) => {
  const kind = syncKind(name);
  const item = `${kind.sync.folder}/${kind.sync.item ?? '<id>'}`;
  return `\`${kind.write.input.type === 'dir' ? `${item}/` : `${item}.yaml`}\`${
    kind.write.input.type === 'dir' ? ' (mirrored exactly)' : ''
  }`;
});

const layout = wrapText(
  `The workspace is the current directory: ${joinAnd(
    layoutItems
  )}. Each file holds what \`hactl apply --file\` accepts for its kind, and storage configs cannot use \`!secret\`, so pulled files may hold credentials such as webhook IDs. \`hactl-lock.json\` records the sha256 hash of each managed item's file form as last pulled or pushed — it is how sync sees edits made on the other side. Remove an ID from the lock by hand to stop managing it; every other file is ignored. Without \`hactl-lock.json\` the directory is not a workspace: a bare pull, or a push with no item files, fails with config_error — \`hactl sync pull <kind> <id>\` starts one. Committing a \`.hactl.json\` ("context") in the workspace pins the target context for every clone.`,
  80
);

const orderNote = wrapText(
  `Before writing, every file is parsed and every pre-write check runs — Home Assistant validation of automation and script configs, and references, where helpers and scripts the same push creates count as known. Creates and updates run in the order ${syncWriteOrder
    .map((name) => syncKind(name).plural)
    .join(
      ', '
    )}; deletes in reverse. Each operation is a verified apply and the lock is rewritten after each one, so a stopped push can be rerun.`,
  80
);

const pullCommand = buildCommand<{ force?: boolean }, [SyncKind?, string?], HactlContext>({
  docs: {
    brief: 'Write live items into the workspace and lock them',
    fullDescription: `Write live items into the workspace and lock them

${layout}

With <kind> <id>, writes the live item's file form to its workspace path
(replacing an existing file, or mirroring the live tree for a component) and
records its hash in hactl-lock.json. An item \`hactl get\` cannot read in file
form, such as a YAML-defined automation, fails as \`get\` does and writes
nothing. Every string scalar a YAML 1.1 or 1.2 parser would resolve to anything
but that string — a number, boolean, null or date — is written double-quoted.

A file that already matches the live item is left byte-for-byte untouched, so
its comments and formatting survive. A file with local edits — content that no
longer matches its lock hash, or an unlocked file that differs from live — is
left alone: without arguments pull lists it in "skipped", with arguments it
fails with \`conflict\`. --force overwrites it either way.

Without arguments, refreshes every locked ID and prints
{ "pulled", "removed", "skipped" }: removed for items HA no longer has (file
and lock entry dropped, unless the file has local edits). Pull changes only
this machine — it never writes to Home Assistant and never invokes Git.

  hactl sync pull
  hactl sync pull automation evening_lights`
  },
  parameters: {
    flags: {
      force: {
        kind: 'boolean',
        optional: true,
        brief: 'Overwrite files with local edits instead of skipping or failing'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: `Kind: ${kindNames}`,
          placeholder: 'kind',
          parse: parseKind,
          optional: true
        },
        { brief: 'Item id', placeholder: 'id', parse: String, optional: true }
      ]
    }
  },
  async func(this: HactlContext, flags, kind, id) {
    if ((kind === undefined) !== (id === undefined)) {
      throw new UsageError('sync pull takes both <kind> and <id>, or neither');
    }
    await syncPull(this, kind, id, flags.force === true);
  }
});

const pushCommand = buildCommand<
  { dryRun?: boolean; allowUnknownRefs?: boolean; force?: boolean },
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

${orderNote}
The first failure stops the push, naming the item and how many operations
completed. On success prints { "operations", "restartRequired" }: one
{ "kind", "id", "operation" } per write and restartRequired when a component
changed — push never reloads, checks the configuration or restarts HA.

Push refuses with \`conflict\`, before writing anything, when a locked item
changed or disappeared in Home Assistant since its lock hash was recorded.
Resolve it with \`hactl sync pull <kind> <id>\` and \`git diff\`, or pass
--force to overwrite anyway. An item edited identically on both sides is a
no-op that only refreshes the lock. Run \`hactl sync push --dry-run\` before
pushing to review this.

--dry-run writes nothing — not HA, the workspace or the lock — and prints the
planned non-noop operations as a JSON array of
{ "kind", "id", "operation", "diff", "issues", "errors" }, as \`hactl apply --dry-run\`
reports them, adding "conflict": true to each one push would refuse.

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
      },
      force: {
        kind: 'boolean',
        optional: true,
        brief: 'Write even when an item changed in Home Assistant'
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
\`hactl sync push\` applies the workspace to Home Assistant. The lock hashes
make both sides visible: push reports \`conflict\` for items that changed or
vanished in Home Assistant, and pull skips files with local edits — \`--force\`
overrides either check, and \`sync push --dry-run\` previews it all. hactl
keeps no state outside the workspace, never invokes Git and never reloads or
restarts: the files, the lock and Home Assistant are all there is. Keep the
workspace's \`.hactl.json\` committed so every clone targets the same context.

  hactl sync pull automation evening_lights
  hactl sync pull
  hactl sync push --dry-run
  hactl sync push`
  }
});

const lockName = 'hactl-lock.json';

const notAWorkspace = (): ConfigError =>
  new ConfigError(
    `no ${lockName} here: this directory is not a sync workspace`,
    'Run sync in the workspace, or start one with `hactl sync pull <kind> <id>`.'
  );

type SyncLock = Partial<Record<SyncKind, Record<string, string>>>;

const itemPath = (name: SyncKind, id: string): string => {
  const kind = syncKind(name);
  return kind.write.input.type === 'dir'
    ? `${kind.sync.folder}/${id}`
    : `${kind.sync.folder}/${id}.yaml`;
};

/** Reads `hactl-lock.json`; undefined when the file does not exist. */
async function readLock(root: string): Promise<SyncLock | undefined> {
  let raw: string;
  try {
    raw = await readFile(join(root, lockName), 'utf8');
  } catch (exc) {
    if (isNotFound(exc)) {
      return undefined;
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
    throw new ConfigError(`${lockName} must be an object mapping sync kinds to id hashes`);
  }
  const lock: SyncLock = {};
  for (const [kind, ids] of Object.entries(data)) {
    if (!isSyncKind(kind)) {
      throw new ConfigError(`${lockName} has unknown kind "${kind}"`);
    }
    if (ids === null || typeof ids !== 'object' || Array.isArray(ids)) {
      throw new ConfigError(`${lockName} "${kind}" is not an object mapping ids to hashes`);
    }
    const hashes: Record<string, string> = {};
    for (const [id, hash] of Object.entries(ids)) {
      if (!validId(syncKind(kind), id)) {
        throw new ConfigError(`${lockName} "${kind}" has an invalid id: "${id}"`);
      }
      if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) {
        throw new ConfigError(`${lockName} "${kind}" "${id}" does not hold a SHA-256 hash`);
      }
      hashes[id] = hash;
    }
    lock[kind] = hashes;
  }
  return lock;
}

/** Writes the lock with only non-empty kinds, in spec order, ids sorted. */
async function writeLock(root: string, lock: SyncLock): Promise<void> {
  const data: Record<string, Record<string, string>> = {};
  for (const kind of syncKinds) {
    const ids = lock[kind];
    if (ids !== undefined && Object.keys(ids).length > 0) {
      data[kind] = Object.fromEntries(Object.entries(ids).sort(([a], [b]) => a.localeCompare(b)));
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

/** The filesystem safety check plus the kind's own `write.checkId`. */
function validId(kind: Syncable, name: string): boolean {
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
async function scanWorkspace(root: string): Promise<WorkspaceItem[]> {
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

/** The lock hash of a live read: the kind's own hook, else the file form's hash. */
function lockHashOf(kind: Syncable, live: PresentLive): string {
  return kind.sync.lockHash?.(live) ?? configHash(live.form);
}

interface WorkspaceFileState {
  readonly exists: boolean;
  /** The canonical hash of the file's form; undefined when it fails to read or parse. */
  readonly hash?: string;
}

/** A file that cannot be parsed into a canonical form counts as locally edited. */
async function workspaceFileState(
  env: GetEnv,
  name: SyncKind,
  kind: Syncable,
  id: string,
  file: string,
  live: LiveRead
): Promise<WorkspaceFileState> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (exc) {
    if (isNotFound(exc)) {
      return { exists: false };
    }
    throw exc;
  }
  try {
    const input = parseYamlMapping(text, `"${itemPath(name, id)}"`);
    const { form } = await kind.write.prepare(env, id, input, live);
    return { exists: true, hash: configHash(form) };
  } catch {
    return { exists: true };
  }
}

/**
 * Pulls one live item into the workspace. 'gone' reports whether removing the
 * file is safe; 'skip' is a file with local edits and no --force.
 */
async function pullItem(
  env: GetEnv,
  root: string,
  name: SyncKind,
  id: string,
  locked: string | undefined,
  force: boolean
): Promise<PullOutcome> {
  const kind = syncKind(name);
  const { active } = env;
  const dir = await assertFolder(root, kind);
  const pull = kind.sync.pull;
  if (pull !== undefined) {
    return pull(env, join(dir, id), id, locked, force);
  }
  const live = await kind.write.read(env, id);
  const file = join(dir, `${id}.yaml`);
  const state = await workspaceFileState(env, name, kind, id, file, live);
  if (live.absent) {
    return {
      result: 'gone',
      safe: force === true || !state.exists || state.hash === locked
    };
  }
  if (live.readOnly !== undefined) {
    throw new ConflictError(`${name} "${id}" is ${live.readOnly} and cannot be synced`);
  }
  const liveHash = configHash(live.form);
  if (state.exists && state.hash === liveHash) {
    return { result: 'pull', hash: liveHash };
  }
  const edited =
    state.exists && (state.hash === undefined || locked === undefined || state.hash !== locked);
  if (edited && force !== true) {
    return { result: 'skip' };
  }
  await mkdir(dir, { recursive: true });
  await writeFile(file, scrubText(serializeForm(live.form), active.token));
  return { result: 'pull', hash: liveHash };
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
async function assertFolder(root: string, kind: Syncable): Promise<string> {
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

/** `sync pull <kind> <id>` pulls one item; without arguments it refreshes the whole lock. */
export async function syncPull(
  context: HactlContext,
  kind: SyncKind | undefined,
  id: string | undefined,
  force: boolean
): Promise<void> {
  const root = context.cwd;
  const stored = await readLock(root);
  if (kind === undefined && stored === undefined) {
    throw notAWorkspace();
  }
  const lock = stored ?? {};
  // The command func rejects a lone <kind> or <id>, so id is present here.
  const wanted = kind === undefined ? undefined : { kind, id: id! };
  const targets =
    wanted === undefined
      ? syncKinds.flatMap((k) => Object.keys(lock[k] ?? {}).map((item) => ({ kind: k, id: item })))
      : [wanted];
  if (wanted !== undefined) {
    syncKind(wanted.kind).write.checkId(wanted.id);
  }
  const active = await resolveActiveContext(context);
  if (targets.some((target) => syncKind(target.kind).write.usesSsh === true)) {
    requireSshTarget(active.context);
  }
  const pulled: { kind: SyncKind; id: string }[] = [];
  const removed: { kind: SyncKind; id: string }[] = [];
  const skipped: { kind: SyncKind; id: string }[] = [];
  const run = async ({ session, read }: Ha): Promise<void> => {
    const env: GetEnv = { context, active, session, read };
    /* eslint-disable no-await-in-loop -- Pulls run in lock order; the first read failure stops the command. */
    for (const target of targets) {
      const outcome = await pullItem(
        env,
        root,
        target.kind,
        target.id,
        lock[target.kind]?.[target.id],
        force
      );
      if (outcome.result === 'pull') {
        lock[target.kind] = { ...(lock[target.kind] ?? {}), [target.id]: outcome.hash };
        pulled.push(target);
      } else if (outcome.result === 'skip') {
        if (kind !== undefined) {
          throw new ConflictError(
            `"${itemPath(target.kind, target.id)}" has local edits`,
            'Commit or stash them, or pass --force.'
          );
        }
        skipped.push(target);
      } else {
        if (kind !== undefined) {
          throw new NotFoundError(`${target.kind} "${target.id}" does not exist`);
        }
        if (outcome.safe) {
          await rm(join(root, itemPath(target.kind, target.id)), {
            recursive: true,
            force: true
          });
          delete lock[target.kind]?.[target.id];
          removed.push(target);
        } else {
          skipped.push(target);
        }
      }
    }
    /* eslint-enable no-await-in-loop */
    await writeLock(root, lock);
  };
  await withHa(context, run, active);
  if (wanted === undefined) {
    printJson(context, { pulled, removed, skipped });
  } else {
    printJson(context, {
      kind: wanted.kind,
      id: wanted.id,
      path: itemPath(wanted.kind, wanted.id)
    });
  }
}

/** The parsed workspace input for one op: a YAML mapping, or a dir kind's `input.read`. */
async function readSyncInput(item: WorkspaceItem): Promise<unknown> {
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
  flags: {
    readonly dryRun?: boolean;
    readonly allowUnknownRefs?: boolean;
    readonly force?: boolean;
  }
): Promise<void> {
  const root = context.cwd;
  const items = await scanWorkspace(root);
  const stored = await readLock(root);
  if (stored === undefined && items.length === 0) {
    throw notAWorkspace();
  }
  const lock = stored ?? {};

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
    for (const id of Object.keys(lock[kind] ?? {})) {
      if (!present.has(`${kind}:${id}`)) {
        ops.push({ kind, id, remove: true });
      }
    }
  }

  const active = await resolveActiveContext(context);
  if (ops.some((op) => syncKind(op.kind).write.usesSsh === true)) {
    requireSshTarget(active.context);
  }

  const run = async ({ session }: Ha): Promise<void> => {
    const env: WriteEnv = { context, active, session };
    // Prefetch references once; items the same push creates count as known.
    let refSets: ReferenceSets | undefined;
    if (ops.some((op) => !op.remove)) {
      const live = await liveReferences(session);
      const merged: Record<string, Set<string>> = Object.fromEntries(
        Object.entries(live).map(([name, ids]) => [name, new Set(ids)])
      );
      for (const op of ops) {
        if (op.remove) {
          continue;
        }
        for (const ref of syncKind(op.kind).sync.provides?.(op.id) ?? []) {
          (merged[ref.kind] ??= new Set()).add(ref.id);
        }
      }
      refSets = merged;
    }

    /* eslint-disable no-await-in-loop -- Preflight reads run in scan order. */
    const planned: { op: PlannedOp; plan?: ApplyPlan }[] = [];
    for (const op of ops) {
      const target = syncKind(op.kind);
      if (op.remove) {
        const live = await target.write.read(env, op.id);
        if (live.absent) {
          planned.push({ op: { ...op, alreadyGone: true } });
          continue;
        }
      }
      planned.push({
        op,
        plan: await planApply(env, target, op.remove, op.id, inputs.get(op), refSets)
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

    // A locked item conflicts when its live hash moved — including its deletion in HA.
    const conflicts = ordered.filter(({ op, plan }) => {
      const locked = lock[op.kind]?.[op.id];
      return (
        locked !== undefined &&
        plan !== undefined &&
        plan.operation !== 'noop' &&
        (plan.live.absent || lockHashOf(syncKind(op.kind), plan.live) !== locked)
      );
    });
    const conflicted = new Set(conflicts.map(({ op }) => `${op.kind}:${op.id}`));

    if (flags.dryRun === true) {
      const previews: unknown[] = [];
      /* eslint-disable no-await-in-loop -- Previews print in write order. */
      for (const { op, plan } of ordered) {
        if (plan !== undefined && plan.operation !== 'noop' && op.alreadyGone !== true) {
          const preview = await previewPlan(env, plan);
          if (conflicted.has(`${op.kind}:${op.id}`)) {
            preview['conflict'] = true;
          }
          previews.push(preview);
        }
      }
      /* eslint-enable no-await-in-loop */
      printJson(context, previews);
      return;
    }

    if (conflicts.length > 0 && flags.force !== true) {
      throw new ConflictError(
        `changed in Home Assistant since the lock recorded them: ${conflicts
          .map(({ op }) => `${op.kind} "${op.id}"`)
          .join(', ')}`,
        'Run `hactl sync pull <kind> <id>` and inspect `git diff`, or pass --force.'
      );
    }

    for (const { plan } of planned) {
      if (plan !== undefined && plan.errors !== undefined && plan.errors.length > 0) {
        throw invalidConfigError(plan);
      }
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
          delete lock[op.kind]?.[op.id];
        } else if (plan !== undefined && plan.operation !== 'noop') {
          const { id: writtenId, back, extras } = await commitPlan(env, plan);
          if (extras['restartRequired'] === true) {
            restartRequired = true;
          }
          operations.push({ kind: op.kind, id: writtenId, operation: plan.operation });
          if (plan.operation === 'delete') {
            delete lock[op.kind]?.[op.id];
          } else if (back !== undefined) {
            lock[op.kind] = {
              ...(lock[op.kind] ?? {}),
              [writtenId]: lockHashOf(syncKind(op.kind), back)
            };
          }
        } else if (plan !== undefined && plan.live.absent === false) {
          // A noop still records the live hash: takeovers and same edits on both sides.
          lock[op.kind] = {
            ...(lock[op.kind] ?? {}),
            [op.id]: lockHashOf(syncKind(op.kind), plan.live)
          };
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
