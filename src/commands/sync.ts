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
import { UsageError, ConfigError, ConflictError, HaError, NotFoundError } from '../core/errors.ts';
import { errorMessage, joinAnd, joinOr, wrapText } from '../core/util.ts';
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
import type { GetEnv, WriteEnv } from '../kinds/kind.ts';
import { resolveActiveContext } from '../local/active.ts';
import { isNotFound, writeJsonFile } from '../local/json-file.ts';
import { scrubText, type Secret } from '../local/secret.ts';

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
  )}. Each file holds what \`hactl apply --file\` accepts for its kind, and storage configs cannot use \`!secret\`, so pulled files may hold credentials such as webhook IDs. Registry files — areas, floors, labels, devices and entities — describe the whole record: a field the file omits is cleared on push, and \`entityId\` is refused (renames happen in Home Assistant or with \`hactl apply entity\`). \`hactl-lock.json\` holds \`version: 1\` and \`items\` mapping each managed kind and id to a \`{ "hash" }\` entry — the sha256 of its file form as last pulled or pushed — plus \`"id"\`, the internal registry id, for entities so a rename in Home Assistant can be followed. The lock is how sync sees edits made on the other side. To stop managing an item, move its file or directory outside the workspace and remove its lock entry before pushing. An unlocked file can take ownership again. A missing locked file can delete the live item or fail for protected records. Without \`hactl-lock.json\` the directory is not a workspace: a bare pull, or a push with no item files, fails with config_error — \`hactl sync pull <kind> <id>\` starts one. Committing a \`.hactl.json\` ("context") in the workspace pins the target context for every clone.`,
  80
);

const orderNote = wrapText(
  `Before writing, every file is parsed and every pre-write check runs — Home Assistant validation of automation and script configs, and references, where what the same push creates (areas, floors, labels, helper and script entity ids) counts as known and what it deletes counts as unknown. Creates and updates run in the order ${syncWriteOrder
    .map((name) => syncKind(name).plural)
    .join(
      ', '
    )}; deletes in reverse. Entities and devices are never created or deleted by sync: a locked one without a file is config_error, and an unlocked file for one that does not exist is not_found — except an entity file whose entity an earlier create registers, which is planned again right before its write. When Home Assistant creates an area, floor or label under another id than its file's, the push stops naming both ids so the file can be renamed. Each operation is a verified apply and the lock is rewritten after each one, so a stopped push can be rerun.`,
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
its comments and formatting survive. The exception is a kind with a header —
devices: their files start with a generated \`# hactl: <text>\` line describing
the live item, and pull keeps even a matching file's header current by
rewriting only that line. A first line starting with \`# hactl:\` belongs to
hactl and is replaced or removed as needed; keep your own comments on other
lines. Push never writes files, so it adds no header — a hand-created file
gets one at its next pull. A file with local edits — content that no longer
matches its lock hash, or an unlocked file that differs from live — is left
alone: without arguments pull lists it in "skipped", with arguments it fails
with \`conflict\`. --force overwrites it either way.

Without arguments, refreshes every locked ID and prints
{ "pulled", "removed", "renamed", "skipped" }: removed for items HA no longer
has (file and lock entry dropped, unless the file has local edits), renamed
for a locked entity Home Assistant renamed — pull follows its registry id,
moves the file and lock entry to the new entity id, and lists it with "from".
A rename whose file has local edits or whose new id is taken is skipped (or
fails a targeted pull with \`conflict\`). A targeted pull of an entity without
a registry entry fails with \`not_found\`. Pull changes only this machine —
it never writes to Home Assistant and never invokes Git.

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
has that ID), and a locked ID without a file is a delete — except entities and
devices, which sync never creates or deletes: a locked one without a file is
config_error, and a file for one that does not exist is not_found, unless a
helper, script, scene or automation in the same push registers the entity —
that file is planned again right before its write and fails then if still
absent. IDs neither locked nor present as files are never read or changed.

${orderNote}
The first failure stops the push, naming the item and how many operations
completed. On success prints { "operations", "restartRequired" }: one
{ "kind", "id", "operation" } per write and restartRequired when a component
changed — push never reloads, checks the configuration or restarts HA.

Push refuses with \`conflict\`, before writing anything, when a locked item
changed or disappeared in Home Assistant since its lock hash was recorded.
Resolve it with \`hactl sync pull <kind> <id>\` and \`git diff\`, or pass
--force to overwrite anyway. A locked entity renamed in Home Assistant is a
conflict even with --force — only \`hactl sync pull\` moves the file and lock
entry. An item edited identically on both sides is a no-op that only refreshes
the lock. Run \`hactl sync push --dry-run\` before pushing to review this.

--dry-run writes nothing — not HA, the workspace or the lock — and prints the
planned non-noop operations as a JSON array of
{ "kind", "id", "operation", "diff", "issues", "errors" }, as \`hactl apply --dry-run\`
reports them, adding "conflict": true to each one push would refuse and
"pending": true to an entity write planned again right before it runs.

  hactl sync push --dry-run
  hactl sync push`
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

interface LockEntry {
  readonly hash: string;
  /** The HA-internal id a tracked kind is pinned to (the entity registry id). */
  readonly id?: string;
}

type SyncLock = Partial<Record<SyncKind, Record<string, LockEntry>>>;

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
    throw new ConfigError(`${lockName} must be an object holding "version": 1 and "items"`);
  }
  for (const key of Object.keys(data)) {
    if (key !== 'version' && key !== 'items') {
      throw new ConfigError(`${lockName} has unknown field "${key}"`);
    }
  }
  const record = data as Record<string, unknown>;
  const version = record['version'];
  if (version !== 1) {
    throw new ConfigError(
      version === undefined
        ? `${lockName} has no "version": this hactl reads version 1`
        : `${lockName} version ${JSON.stringify(version)} is not supported: this hactl reads version 1`
    );
  }
  const items = record['items'];
  if (items === null || typeof items !== 'object' || Array.isArray(items)) {
    throw new ConfigError(`${lockName} "items" must be an object mapping sync kinds to ids`);
  }
  const lock: SyncLock = {};
  for (const [kind, ids] of Object.entries(items)) {
    if (!isSyncKind(kind)) {
      throw new ConfigError(`${lockName} has unknown kind "${kind}"`);
    }
    if (ids === null || typeof ids !== 'object' || Array.isArray(ids)) {
      throw new ConfigError(`${lockName} "items" "${kind}" is not an object of lock entries`);
    }
    const tracked = syncKind(kind).sync.tracking !== undefined;
    const entries: Record<string, LockEntry> = {};
    for (const [id, entry] of Object.entries(ids)) {
      if (!validId(syncKind(kind), id)) {
        throw new ConfigError(`${lockName} "${kind}" has an invalid id: "${id}"`);
      }
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new ConfigError(`${lockName} "${kind}" "${id}" is not a lock entry object`);
      }
      for (const key of Object.keys(entry)) {
        if (key !== 'hash' && key !== 'id') {
          throw new ConfigError(`${lockName} "${kind}" "${id}" has unknown field "${key}"`);
        }
      }
      const fields = entry as Record<string, unknown>;
      const hash = fields['hash'];
      if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) {
        throw new ConfigError(`${lockName} "${kind}" "${id}" does not hold a SHA-256 hash`);
      }
      const stableId = fields['id'];
      if (tracked) {
        if (typeof stableId !== 'string' || stableId === '') {
          throw new ConfigError(`${lockName} "${kind}" "${id}" lacks the registry "id"`);
        }
        entries[id] = { hash, id: stableId };
      } else {
        if (stableId !== undefined) {
          throw new ConfigError(`${lockName} "${kind}" "${id}" must not hold "id"`);
        }
        entries[id] = { hash };
      }
    }
    lock[kind] = entries;
  }
  return lock;
}

/** Writes the lock with only non-empty kinds, in spec order, ids sorted. */
async function writeLock(root: string, lock: SyncLock): Promise<void> {
  const items: Record<string, Record<string, LockEntry>> = {};
  for (const kind of syncKinds) {
    const ids = lock[kind];
    if (ids !== undefined && Object.keys(ids).length > 0) {
      items[kind] = Object.fromEntries(Object.entries(ids).sort(([a], [b]) => a.localeCompare(b)));
    }
  }
  await writeJsonFile(join(root, lockName), { version: 1, items }, 0o666);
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

/** The lock entry a present live read verifies into: the hash plus the tracked registry id. */
function lockEntryOf(kind: Syncable, live: PresentLive): LockEntry {
  const stableId = kind.sync.tracking?.stableId(live);
  return { hash: lockHashOf(kind, live), ...(stableId === undefined ? {} : { id: stableId }) };
}

/** Resolves a tracked item HA may have renamed: its registry id first, then the file id. */
async function locate(
  env: WriteEnv,
  kind: Syncable,
  id: string,
  stableId: string | undefined
): Promise<{ id: string; live: LiveRead }> {
  const live = await kind.write.read(env, id);
  const tracking = kind.sync.tracking;
  if (
    tracking === undefined ||
    stableId === undefined ||
    (live.absent === false && tracking.stableId(live) === stableId)
  ) {
    return { id, live };
  }
  const moved = await tracking.currentId(env, stableId);
  if (moved !== undefined && moved !== id) {
    return { id: moved, live: await kind.write.read(env, moved) };
  }
  return { id, live };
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
    const filled = kind.sync.fileInput?.(input, itemPath(name, id)) ?? input;
    const { form } = await kind.write.prepare(env, id, filled, live);
    return { exists: true, hash: configHash(form) };
  } catch {
    return { exists: true };
  }
}

type PullResult =
  | { readonly result: 'pull'; readonly id: string; readonly entry: LockEntry }
  | { readonly result: 'rename'; readonly id: string; readonly entry: LockEntry }
  | { readonly result: 'gone'; readonly safe: boolean }
  | { readonly result: 'skip'; readonly reason: string; readonly hint?: string };

/**
 * Pulls one live item into the workspace. 'gone' reports whether removing the
 * file is safe; 'skip' carries the conflict reason a targeted pull fails with;
 * 'rename' already moved the file to the new id.
 */
async function pullItem(
  env: GetEnv,
  root: string,
  name: SyncKind,
  id: string,
  lockIds: Record<string, LockEntry> | undefined,
  force: boolean
): Promise<PullResult> {
  const kind = syncKind(name);
  const { active } = env;
  const dir = await assertFolder(root, kind);
  const locked = lockIds?.[id];
  const pull = kind.sync.pull;
  if (pull !== undefined) {
    const outcome = await pull(env, join(dir, id), id, locked?.hash, force);
    if (outcome.result === 'pull') {
      return { result: 'pull', id, entry: { hash: outcome.hash } };
    }
    if (outcome.result === 'skip') {
      return { result: 'skip', reason: `"${itemPath(name, id)}" has local edits` };
    }
    return outcome;
  }
  const at = await locate(env, kind, id, locked?.id);
  const live = at.live;
  const file = join(dir, `${id}.yaml`);
  const state = await workspaceFileState(env, name, kind, id, file, live);
  if (live.absent) {
    return {
      result: 'gone',
      safe: force === true || !state.exists || state.hash === locked?.hash
    };
  }
  if (live.readOnly !== undefined) {
    throw new ConflictError(`${name} "${id}" is ${live.readOnly} and cannot be synced`);
  }
  if (at.id !== id) {
    const target = join(dir, `${at.id}.yaml`);
    const edited = state.exists && (state.hash === undefined || state.hash !== locked?.hash);
    const occupied =
      lockIds?.[at.id] !== undefined ||
      (await lstat(target).then(
        () => true,
        () => false
      ));
    if (occupied || (edited && force !== true)) {
      return {
        result: 'skip',
        reason: occupied
          ? `${name} "${id}" was renamed to "${at.id}" in Home Assistant, but "${itemPath(name, at.id)}" is taken`
          : `${name} "${id}" was renamed to "${at.id}" in Home Assistant, but "${itemPath(name, id)}" has local edits`,
        ...(occupied ? { hint: 'Move or delete the other file (or its lock entry) first.' } : {})
      };
    }
    await mkdir(dir, { recursive: true });
    await writeFile(target, pulledText(kind, live, active.token));
    await rm(file, { force: true });
    return { result: 'rename', id: at.id, entry: lockEntryOf(kind, live) };
  }
  const liveHash = configHash(live.form);
  if (state.exists && state.hash === liveHash) {
    if ('header' in kind.sync && kind.sync.header !== undefined) {
      await refreshHeader(file, headerText(kind, live), active.token);
    }
    return { result: 'pull', id, entry: lockEntryOf(kind, live) };
  }
  const edited =
    state.exists &&
    (state.hash === undefined || locked === undefined || state.hash !== locked.hash);
  if (edited && force !== true) {
    return { result: 'skip', reason: `"${itemPath(name, id)}" has local edits` };
  }
  await mkdir(dir, { recursive: true });
  await writeFile(file, pulledText(kind, live, active.token));
  return { result: 'pull', id, entry: lockEntryOf(kind, live) };
}

const headerMark = '# hactl:';

function headerText(kind: Syncable, live: PresentLive): string | undefined {
  if (!('header' in kind.sync) || kind.sync.header === undefined) {
    return undefined;
  }
  const text = kind.sync
    .header(live)
    ?.replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text === '' ? undefined : text;
}

function pulledText(kind: Syncable, live: PresentLive, token: Secret): string {
  const header = headerText(kind, live);
  const body = serializeForm(live.form);
  return scrubText(header === undefined ? body : `${headerMark} ${header}\n${body}`, token);
}

/** Rewrites only the first line, so a matching file keeps every other byte. */
async function refreshHeader(
  file: string,
  header: string | undefined,
  token: Secret
): Promise<void> {
  const text = await readFile(file, 'utf8');
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const nl = text.indexOf('\n', start);
  const end = nl === -1 ? text.length : nl;
  const crlf = end > start && text[end - 1] === '\r';
  const first = text.slice(start, crlf ? end - 1 : end);
  const eol = nl === -1 ? '' : crlf ? '\r\n' : '\n';
  const rest = nl === -1 ? '' : text.slice(nl + 1);
  const line = header === undefined ? undefined : scrubText(`${headerMark} ${header}`, token);
  let next: string;
  if (first.startsWith(headerMark)) {
    next =
      line === undefined ? text.slice(0, start) + rest : text.slice(0, start) + line + eol + rest;
  } else if (line === undefined) {
    return;
  } else {
    next = `${text.slice(0, start)}${line}${eol === '' ? '\n' : eol}${text.slice(start)}`;
  }
  if (next !== text) {
    await writeFile(file, next);
  }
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
  const renamed: { kind: SyncKind; id: string; from: string }[] = [];
  const skipped: { kind: SyncKind; id: string }[] = [];
  let wantedId = wanted?.id;
  const run = async ({ session, read }: Ha): Promise<void> => {
    const env: GetEnv = { context, active, session, read };
    /* eslint-disable no-await-in-loop -- Pulls run in lock order; the first read failure stops the command. */
    for (const target of targets) {
      const outcome = await pullItem(env, root, target.kind, target.id, lock[target.kind], force);
      if (outcome.result === 'pull') {
        (lock[target.kind] ??= {})[target.id] = outcome.entry;
        pulled.push(target);
        wantedId = outcome.id;
      } else if (outcome.result === 'rename') {
        delete lock[target.kind]?.[target.id];
        (lock[target.kind] ??= {})[outcome.id] = outcome.entry;
        renamed.push({ kind: target.kind, id: outcome.id, from: target.id });
        wantedId = outcome.id;
      } else if (outcome.result === 'skip') {
        if (kind !== undefined) {
          throw new ConflictError(
            outcome.reason,
            outcome.hint ?? 'Commit or stash them, or pass --force.'
          );
        }
        skipped.push(target);
      } else {
        if (kind !== undefined) {
          throw new NotFoundError(
            `${target.kind} "${target.id}" does not exist`,
            syncKind(target.kind).sync.notFoundHint
          );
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
    printJson(context, { pulled, removed, renamed, skipped });
  } else {
    const printedId = wantedId ?? wanted.id;
    printJson(context, {
      kind: wanted.kind,
      id: printedId,
      path: itemPath(wanted.kind, printedId)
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
    const parsed = parseYamlMapping(text, `"${itemPath(item.kind, item.id)}"`);
    return kind.sync.fileInput?.(parsed, itemPath(item.kind, item.id)) ?? parsed;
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
  /** A write re-planned right before it runs, when an earlier create may register it. */
  readonly pending?: boolean;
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
  const inputs = new Map<string, unknown>();
  for (const item of items) {
    const op: PlannedOp = { kind: item.kind, id: item.id, remove: false };
    inputs.set(`${item.kind}:${item.id}`, await readSyncInput(item));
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
    // Remove ops resolve first: `keep` kinds fail, and the reference sets below
    // subtract only what still-live items provide.
    const liveOf = new Map<PlannedOp, LiveRead>();
    const gone = new Set<PlannedOp>();
    /* eslint-disable no-await-in-loop -- Live reads run in scan order; the first failure stops the push. */
    for (const op of ops) {
      if (!op.remove) {
        continue;
      }
      const target = syncKind(op.kind);
      const at = await locate(env, target, op.id, lock[op.kind]?.[op.id]?.id);
      if (at.live.absent) {
        gone.add(op);
        continue;
      }
      if (target.sync.keep === true) {
        throw new ConfigError(
          `${op.kind} "${at.id}" is locked but "${itemPath(op.kind, op.id)}" is missing: sync never deletes it`,
          `Restore the file, or remove "${op.id}" from the ${op.kind} lock entries to stop managing it.`
        );
      }
      liveOf.set(op, at.live);
    }
    /* eslint-enable no-await-in-loop */

    // References count what the same push creates as known and deletes as unknown.
    let refSets: ReferenceSets | undefined;
    if (ops.some((op) => !op.remove)) {
      const live = await liveReferences(session);
      const merged: Record<string, Set<string>> = Object.fromEntries(
        Object.entries(live).map(([name, ids]) => [name, new Set(ids)])
      );
      for (const op of ops) {
        for (const ref of syncKind(op.kind).sync.provides?.(op.id) ?? []) {
          if (!op.remove) {
            (merged[ref.kind] ??= new Set()).add(ref.id);
          } else if (!gone.has(op)) {
            merged[ref.kind]?.delete(ref.id);
          }
        }
      }
      refSets = merged;
    }

    /* eslint-disable no-await-in-loop -- Preflight reads run in scan order. */
    const deferred: { op: PlannedOp; live: LiveRead }[] = [];
    const planned: { op: PlannedOp; plan?: ApplyPlan }[] = [];
    for (const op of ops) {
      const target = syncKind(op.kind);
      const locked = lock[op.kind]?.[op.id];
      if (op.remove) {
        if (gone.has(op)) {
          planned.push({ op: { ...op, alreadyGone: true } });
        } else {
          planned.push({
            op,
            plan: await planApply(env, target, true, op.id, undefined, { live: liveOf.get(op) })
          });
        }
        continue;
      }
      const at = await locate(env, target, op.id, locked?.id);
      if (at.id !== op.id) {
        throw new ConflictError(
          `${op.kind} "${op.id}" was renamed to "${at.id}" in Home Assistant`,
          'Run `hactl sync pull` to move its file and lock entry.'
        );
      }
      if (at.live.absent && !target.write.canCreate) {
        if (locked !== undefined) {
          throw new ConflictError(
            `${op.kind} "${op.id}" no longer exists in Home Assistant`,
            'Restore it there, or run `hactl sync pull` to drop its file and lock entry.'
          );
        }
        if (target.sync.awaitsEntities === true) {
          deferred.push({ op, live: at.live });
          continue;
        }
      }
      planned.push({
        op,
        plan: await planApply(env, target, false, op.id, inputs.get(`${op.kind}:${op.id}`), {
          refSets,
          live: at.live
        })
      });
    }
    if (deferred.length > 0) {
      const creates = planned.some(
        ({ op, plan }) =>
          plan?.operation === 'create' && syncKind(op.kind).sync.createsEntities === true
      );
      if (!creates) {
        const first = deferred[0]!;
        throw new NotFoundError(`${first.op.kind} "${first.op.id}" does not exist`);
      }
      for (const { op, live } of deferred) {
        planned.push({
          op: { ...op, pending: true },
          plan: await planApply(
            env,
            syncKind(op.kind),
            false,
            op.id,
            inputs.get(`${op.kind}:${op.id}`),
            { refSets, live, pending: true }
          )
        });
      }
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
        (plan.live.absent || lockHashOf(syncKind(op.kind), plan.live) !== locked.hash)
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
          if (op.pending === true) {
            preview['pending'] = true;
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
          // A pending op is re-planned now that earlier creates ran; still-absent
          // fails here like any other write.
          const ready =
            op.pending === true
              ? await planApply(env, plan.kind, false, op.id, inputs.get(`${op.kind}:${op.id}`), {
                  refSets
                })
              : plan;
          if (ready.operation === 'noop') {
            if (ready.live.absent === false) {
              (lock[op.kind] ??= {})[op.id] = lockEntryOf(syncKind(op.kind), ready.live);
            }
          } else {
            const { id: writtenId, back, extras } = await commitPlan(env, ready);
            if (extras['restartRequired'] === true) {
              restartRequired = true;
            }
            if (ready.operation === 'create' && writtenId !== op.id) {
              throw new HaError(
                `${op.kind} "${op.id}" was created as "${writtenId}": Home Assistant assigns its own ids`,
                `Rename "${itemPath(op.kind, op.id)}" to "${itemPath(op.kind, writtenId)}" and update references to "${op.id}", then push again.`
              );
            }
            operations.push({ kind: op.kind, id: writtenId, operation: ready.operation });
            if (ready.operation === 'delete') {
              delete lock[op.kind]?.[op.id];
            } else if (back !== undefined) {
              (lock[op.kind] ??= {})[writtenId] = lockEntryOf(syncKind(op.kind), back);
            }
          }
        } else if (plan !== undefined && plan.live.absent === false) {
          // A noop still records the live hash: takeovers and same edits on both sides.
          (lock[op.kind] ??= {})[op.id] = lockEntryOf(syncKind(op.kind), plan.live);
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
