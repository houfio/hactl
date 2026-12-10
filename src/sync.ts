import { randomUUID } from 'node:crypto';
import { mkdir, realpath, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { resolveActiveContext, type ActiveContext } from './active.ts';
import { causeMessage } from './cause.ts';
import { rejectYamlCollision } from './commands/config-refs.ts';
import {
  componentScope,
  diffManifests,
  pushComponent,
  writeComponentTree,
  type ComponentManifest,
  type PresentManifest
} from './components.ts';
import { configHash, isConfigKind, persistEditorConfig } from './config-store.ts';
import { printJson, type HactlContext } from './context.ts';
import { baseUrl } from './contexts.ts';
import {
  AdminRequiredError,
  ConfigError,
  ConflictError,
  HaError,
  HactlError,
  NotFoundError,
  UnauthorizedError,
  UsageError
} from './errors.ts';
import { readHa, withHa } from './ha.ts';
import { hasRedactionPlaceholder, redactData, redactKnownError, redactText } from './redact.ts';
import { locked, privateDir, remove, replaceBytes, save } from './state-files.ts';
import type { StoredItem } from './storage-items.ts';
import {
  desiredOf,
  exportLive,
  kindFamily,
  liveIO,
  readLive,
  reviewChanges,
  semanticOf,
  storageAdapterOf,
  storageDesired,
  validateWrite as validateKindWrite,
  type Desired,
  type LiveIO
} from './sync-kinds.ts';
import {
  enrollmentJournals,
  enrollmentPath,
  intentPath,
  journalPath,
  load,
  planPath,
  preimageDirPath,
  preimagePath,
  privateId,
  syncFolder,
  targetLock,
  workspaceLock,
  type Enrollment,
  type Intent,
  type Journal,
  type JournalOperation,
  type Operation,
  type Outcome,
  type Plan,
  type PlanItem,
  type Target
} from './sync-state.ts';
import {
  inputDigest,
  keyOf,
  kindPath,
  manifestBytes,
  manifestName,
  readWorkspace,
  requireFreePath,
  requireSameFile,
  type Entry,
  type Fingerprint,
  type Layout,
  type Resource,
  type SyncKind,
  type Workspace
} from './sync-workspace.ts';
import { isObject } from './util.ts';

const newPlan = 'Run `hactl sync plan` and review its output before approving another apply.';
const repair =
  'Inspect the local manifest and body files and restore the intended export before retrying.';
const sameTarget = (a: Target, b: Target) => a.context === b.context && a.url === b.url;
const targetOf = (active: ActiveContext): Target => ({
  context: active.context.name,
  url: baseUrl(active.context)
});
const lineage = ({ revision, baseline }: Enrollment) => configHash([revision, baseline]);

async function setBaseline(
  folder: string,
  enrollment: Enrollment,
  ref: Resource,
  value: Fingerprint
) {
  enrollment.baseline[keyOf(ref)] = value;
  await save(enrollmentPath(folder, enrollment.root), enrollment);
}

async function forgetBaseline(folder: string, enrollment: Enrollment, ref: Resource) {
  delete enrollment.baseline[keyOf(ref)];
  await save(enrollmentPath(folder, enrollment.root), enrollment);
}

/** An absent fingerprint means the ID is no longer owned: forget the key instead of recording null. */
const recordBaseline = (
  folder: string,
  enrollment: Enrollment,
  ref: Resource,
  value: Fingerprint
) =>
  value === null
    ? forgetBaseline(folder, enrollment, ref)
    : setBaseline(folder, enrollment, ref, value);

async function recoverLocal(folder: string, enrollment: Enrollment, workspace: Workspace) {
  const path = intentPath(folder, enrollment.id);
  const intent = await load<Intent>(path);
  if (intent === undefined) return;
  if (workspace.digest !== intent.result) {
    throw new ConflictError('an interrupted sync export needs local repair', repair);
  }
  if (intent.absentPath !== undefined) await requireFreePath(workspace.root, intent.absentPath);
  if (intent.forget === true) {
    await forgetBaseline(folder, enrollment, intent.resource);
  } else {
    await recordBaseline(folder, enrollment, intent.resource, intent.value ?? null);
  }
  await remove(path);
}

interface Sync {
  readonly context: HactlContext;
  readonly active: ActiveContext;
  readonly folder: string;
  readonly enrollment: Enrollment;
  readonly io: LiveIO;
}

async function withEnrollment(context: HactlContext, run: (sync: Sync) => Promise<unknown>) {
  const root = await realpath(context.cwd);
  const active = await resolveActiveContext(context);
  const target = targetOf(active);
  const folder = syncFolder(context);
  try {
    await locked(folder, workspaceLock(root), async () => {
      const enrollment = await load<Enrollment>(enrollmentPath(folder, root));
      if (enrollment?.root !== root || !sameTarget(enrollment, target)) {
        throw new ConflictError(
          'workspace is not enrolled for the selected context and URL',
          'Confirm the target with `hactl sync enroll <context> <url>`. Use --replace to change enrollment.'
        );
      }
      const io = liveIO(context, active, folder, enrollment);
      try {
        await locked(folder, targetLock(target), () =>
          run({ context, active, folder, enrollment, io })
        );
      } finally {
        io.close();
      }
    });
  } catch (error) {
    throw redactKnownError(error, new Set(), active.token);
  }
}

export async function enroll(context: HactlContext, name: string, url: string, replace: boolean) {
  const active = await resolveActiveContext(context);
  const selected = targetOf(active);
  let normalizedUrl: string;
  try {
    normalizedUrl = new URL(url).href.replace(/\/+$/, '');
  } catch {
    throw new UsageError('enrollment requires the selected context URL');
  }
  if (!sameTarget(selected, { context: name, url: normalizedUrl })) {
    throw new ConflictError(
      'enrollment arguments do not match the selected context and normalized URL'
    );
  }
  const folder = syncFolder(context);
  try {
    const root = await realpath(context.cwd);
    await locked(folder, workspaceLock(root), async () => {
      await readWorkspace(root);
      const path = enrollmentPath(folder, root);
      let enrollment = await load<Enrollment>(path);
      if (enrollment !== undefined && !replace && !sameTarget(enrollment, selected)) {
        throw new ConflictError(
          'workspace is already enrolled for a different target: use --replace'
        );
      }
      if (enrollment === undefined || replace) {
        enrollment = {
          version: 1,
          root,
          id: randomUUID(),
          revision: randomUUID(),
          ...selected,
          baseline: {},
          route: { ssh: active.context.ssh ?? null, install: active.context.install }
        };
        await save(path, enrollment);
      }
      printJson(context, redactData({ enrollmentId: enrollment.id, ...selected }, active.token));
    });
  } catch (error) {
    throw redactKnownError(error, new Set(), active.token);
  }
}

async function workspaceOf(sync: Sync): Promise<Workspace> {
  let workspace: Workspace;
  try {
    workspace = await readWorkspace(sync.enrollment.root);
  } catch (error) {
    if ((await load<Intent>(intentPath(sync.folder, sync.enrollment.id))) !== undefined) {
      throw new ConflictError('an interrupted sync export needs local repair', repair);
    }
    throw error;
  }
  const token = sync.active.token.reveal();
  if (token !== '' && workspace.entries.some(({ id }) => id.includes(token))) {
    throw new ConfigError('a sync resource ID contains the active token');
  }
  await recoverLocal(sync.folder, sync.enrollment, workspace);
  return workspace;
}

/** The manifest layout's export path for a new entry, rendered with its real ID. */
function layoutSource(ref: Resource, layout: Layout | undefined): string | undefined {
  const template = layout?.[ref.kind];
  if (template === undefined) return undefined;
  const rendered = template.replace('{id}', ref.id);
  try {
    kindPath(ref.kind, rendered);
  } catch {
    throw new ConfigError(
      `sync layout template "${template}" for ${ref.kind} cannot render a path for "${ref.id}"`
    );
  }
  return rendered;
}

interface Expected {
  readonly ref: Resource;
  readonly entry?: Entry;
  readonly pruned?: true;
  readonly desired: Desired;
}

/** Manifest entries, then owned IDs without an entry sorted by kind and ID as absent desired state. */
function expectedItems(workspace: Workspace, enrollment: Enrollment): Expected[] {
  const items: Expected[] = workspace.entries.map((entry) => ({
    ref: entry,
    entry,
    desired: desiredOf(workspace, entry)
  }));
  const owned = new Set(workspace.entries.map((entry) => keyOf(entry)));
  const pruned = Object.keys(enrollment.baseline)
    .filter((key) => !owned.has(key))
    .sort();
  for (const key of pruned) {
    const split = key.indexOf(':');
    items.push({
      ref: { kind: key.slice(0, split) as SyncKind, id: key.slice(split + 1) },
      pruned: true,
      desired: { type: 'absent' }
    });
  }
  return items;
}

/** Remove an entry, its file or directory and the baseline, recoverable through the same intent as exports. */
async function removeOwnedEntry(
  sync: Sync,
  workspace: Workspace,
  ref: Resource,
  original: Entry,
  removedPath: string
): Promise<void> {
  const { folder, enrollment } = sync;
  const entries = workspace.entries.filter((item) => item !== original);
  const manifest = manifestBytes(entries, workspace.layout);
  const files = new Map(workspace.files);
  files.delete(removedPath);
  const dirs = new Map(workspace.dirs);
  dirs.delete(removedPath);
  const intent: Intent = {
    version: 1,
    resource: ref,
    result: inputDigest(manifest, entries, files, dirs),
    forget: true,
    absentPath: removedPath
  };
  if ((await readWorkspace(workspace.root)).digest !== workspace.digest) {
    throw new ConflictError('workspace changed during export');
  }
  await save(intentPath(folder, enrollment.id), intent);
  if ((await readWorkspace(workspace.root)).digest !== workspace.digest) {
    throw new ConflictError('workspace changed during export', repair);
  }
  const file = workspace.files.get(removedPath);
  if (file !== undefined) {
    await requireSameFile(workspace.root, removedPath, file.bytes);
    await remove(join(workspace.root, removedPath));
  } else {
    await rm(join(workspace.root, removedPath), { recursive: true, force: true });
  }
  if (!manifest.equals(workspace.manifest)) {
    await replaceBytes(join(workspace.root, manifestName), manifest);
  }
  await recoverLocal(folder, enrollment, await readWorkspace(workspace.root));
}

export async function exportConfig(
  context: HactlContext,
  ref: Resource,
  mode: 'adopt' | 'pull',
  acceptDeletion = false,
  overwrite = false,
  path?: string
) {
  await withEnrollment(context, async (sync) => {
    if (path !== undefined) {
      if (mode !== 'adopt' || overwrite) {
        throw new UsageError('--path only applies to adopting a new entry');
      }
      try {
        kindPath(ref.kind, path);
      } catch (error) {
        throw new UsageError(causeMessage(error));
      }
    }
    const { active, enrollment, folder, io } = sync;
    const workspace = await workspaceOf(sync);
    const key = keyOf(ref);
    const original = workspace.entries.find((entry) => keyOf(entry) === key);
    const baseline = enrollment.baseline[key];
    const family = kindFamily(ref);
    if (mode === 'adopt' && original !== undefined && !overwrite) {
      throw new ConflictError(
        'adopt will not overwrite an existing manifest entry',
        baseline === undefined
          ? `To replace the local body with the live one, use \`hactl sync adopt ${ref.kind} ${ref.id} --overwrite\`.`
          : undefined
      );
    }
    if (overwrite) {
      if (original === undefined) {
        throw new ConflictError(
          'adopt --overwrite needs an existing manifest entry',
          `Run \`hactl sync adopt ${ref.kind} ${ref.id}\` without --overwrite.`
        );
      }
      if (baseline !== undefined) {
        throw new ConflictError(
          'adopt --overwrite only applies to entries without a baseline',
          `Import HA-only drift with \`hactl sync pull ${ref.kind} ${ref.id}\` instead.`
        );
      }
    }
    if (mode === 'pull' && (original === undefined || baseline === undefined)) {
      throw new ConflictError('pull needs an explicitly owned resource with an accepted baseline');
    }
    if (acceptDeletion && family === 'component') {
      throw new UsageError('--accept-deletion does not apply to custom-component');
    }
    if (
      !overwrite &&
      original !== undefined &&
      semanticOf(ref, desiredOf(workspace, original)) !== baseline
    ) {
      throw new ConflictError('pull will not replace local edits');
    }
    const live = await readLive(io, ref);
    if (live.state === 'unavailable') throw live.error;
    if (
      mode === 'pull' &&
      ref.kind === 'dashboard' &&
      live.state === 'present' &&
      (live.body as { body?: unknown }).body === null
    ) {
      throw new ConflictError(
        `dashboard "${ref.id}" has no stored body; its removal is not pulled`
      );
    }
    if (mode === 'adopt' && live.state === 'absent') {
      throw new NotFoundError(
        family === 'editor' ? 'no editor-managed config to adopt' : `no live ${ref.kind} to adopt`
      );
    }
    if (mode === 'pull' && live.semantic === baseline) {
      throw new ConflictError('pull requires HA-only drift');
    }
    if (live.state === 'absent') {
      if (family === 'component') {
        throw new ConflictError('sync does not import component deletions');
      }
      if (!acceptDeletion) {
        throw new ConflictError(
          'HA deleted this config: pass --accept-deletion to import its absence'
        );
      }
    }
    const source =
      original === undefined
        ? mode === 'adopt'
          ? (path ?? layoutSource(ref, workspace.layout))
          : undefined
        : 'file' in original
          ? original.file
          : 'dir' in original
            ? original.dir
            : undefined;
    if (live.state === 'absent') {
      await removeOwnedEntry(sync, workspace, ref, original!, source!);
      printJson(context, redactData({ ...ref, operation: mode, deleted: true }, active.token));
      return;
    }
    const payload = await exportLive(io, ref, live, source);
    const entry: Entry =
      payload.type === 'dir'
        ? { ...ref, dir: payload.dir }
        : payload.meta !== undefined
          ? { ...ref, file: payload.file, meta: payload.meta }
          : { ...ref, file: payload.file };
    const entries =
      original === undefined
        ? [...workspace.entries, entry]
        : workspace.entries.map((item) => (item === original ? entry : item));
    const manifest = manifestBytes(entries, workspace.layout);
    const files = new Map(workspace.files);
    const dirs = new Map(workspace.dirs);
    const create = original === undefined;
    if (payload.type === 'file') {
      if (create) {
        if (files.has(payload.file) || dirs.has(payload.file)) {
          throw new ConflictError('another entry already uses the export path');
        }
        await requireFreePath(workspace.root, payload.file);
      }
      files.set(payload.file, { bytes: payload.bytes, body: payload.body });
    } else if (payload.type === 'dir') {
      if (create) {
        if (files.has(payload.dir) || dirs.has(payload.dir)) {
          throw new ConflictError('another entry already uses the export path');
        }
        await requireFreePath(workspace.root, payload.dir);
      }
      dirs.set(payload.dir, { manifest: payload.manifest, files: payload.files });
    }
    const intent: Intent = {
      version: 1,
      resource: ref,
      result: inputDigest(manifest, entries, files, dirs),
      value: live.semantic
    };
    if ((await readWorkspace(workspace.root)).digest !== workspace.digest) {
      throw new ConflictError('workspace changed during export');
    }
    await save(intentPath(folder, enrollment.id), intent);
    if ((await readWorkspace(workspace.root)).digest !== workspace.digest) {
      throw new ConflictError('workspace changed during export', repair);
    }
    if (payload.type === 'file') {
      const existing = create ? undefined : workspace.files.get(payload.file);
      if (!existing?.bytes.equals(payload.bytes)) {
        if (create) {
          await mkdir(join(workspace.root, dirname(payload.file)), { recursive: true });
        }
        await replaceBytes(join(workspace.root, payload.file), payload.bytes, create);
      }
    } else if (payload.type === 'dir') {
      await writeComponentTree(
        join(workspace.root, payload.dir),
        payload.files,
        payload.manifest.hash,
        'replace'
      );
    }
    if (!manifest.equals(workspace.manifest)) {
      await replaceBytes(join(workspace.root, manifestName), manifest);
    }
    await recoverLocal(folder, enrollment, await readWorkspace(workspace.root));
    printJson(
      context,
      redactData(
        {
          ...ref,
          operation: mode,
          ...(payload.type === 'dir' ? { dir: payload.dir } : { file: payload.file }),
          ...(overwrite ? { overwritten: true } : {})
        },
        active.token
      )
    );
  });
}

export async function releaseConfig(context: HactlContext, ref: Resource) {
  await withEnrollment(context, async (sync) => {
    const { active, enrollment, folder } = sync;
    const workspace = await workspaceOf(sync);
    const key = keyOf(ref);
    const original = workspace.entries.find((entry) => keyOf(entry) === key);
    const baseline = enrollment.baseline[key];
    if (original === undefined) {
      if (baseline === undefined) {
        throw new NotFoundError(
          `nothing to release: no manifest entry or baseline for ${ref.kind} "${ref.id}"`
        );
      }
      await forgetBaseline(folder, enrollment, ref);
      printJson(context, redactData({ ...ref, operation: 'release' }, active.token));
      return;
    }
    if (baseline !== undefined && semanticOf(ref, desiredOf(workspace, original)) !== baseline) {
      throw new ConflictError(
        'release would discard local changes that were not applied: apply them first or restore the entry'
      );
    }
    const removedPath = 'file' in original ? original.file : original.dir;
    await removeOwnedEntry(sync, workspace, ref, original, removedPath);
    printJson(
      context,
      redactData(
        {
          ...ref,
          operation: 'release',
          ...('file' in original ? { file: original.file } : { dir: original.dir })
        },
        active.token
      )
    );
  });
}

function drift(baseline: Fingerprint, local: Fingerprint, live: Fingerprint): Outcome {
  if (local === baseline) return live === baseline ? 'unchanged' : 'HA-only';
  if (live === baseline) return 'local-only';
  return local === live ? 'converged' : 'divergent';
}

export async function planSync(context: HactlContext, summary = false) {
  await withEnrollment(context, async (sync) => {
    const { active, enrollment, folder } = sync;
    const workspace = await workspaceOf(sync);
    const plan: Plan = {
      version: 1,
      normalization: 1,
      context: enrollment.context,
      url: enrollment.url,
      id: randomUUID(),
      enrollment: enrollment.id,
      input: workspace.digest,
      baseline: lineage(enrollment),
      items: []
    };
    const items: PlanItem[] = [];
    const review = [];
    /* eslint-disable no-await-in-loop -- Bound HA reads and retain manifest order. */
    for (const wanted of expectedItems(workspace, enrollment)) {
      const { ref, desired, pruned } = wanted;
      const { kind, id } = ref;
      const fingerprint = semanticOf(ref, desired);
      const baseline = enrollment.baseline[keyOf(ref)];
      let outcome: Outcome;
      let operation: Operation | undefined;
      let blocked: string | undefined;
      let issues: Awaited<ReturnType<typeof validateKindWrite>> = [];
      const live = await readLive(sync.io, ref);
      if (live.state === 'unavailable') {
        outcome = 'unavailable';
        blocked = causeMessage(live.error);
      } else if (baseline === undefined && live.state === 'present') {
        if (fingerprint === live.semantic) {
          // No baseline to drift from, but local equals live: apply records it.
          outcome = 'converged';
        } else {
          outcome = 'divergent';
          blocked = `existing config differs from the local body: make them match, or replace the local body with \`hactl sync adopt ${kind} ${id} --overwrite\``;
        }
      } else if (
        desired.type !== 'absent' &&
        kindFamily(ref) !== 'editor' &&
        live.state === 'absent' &&
        baseline !== undefined
      ) {
        outcome = 'divergent';
        blocked =
          kindFamily(ref) === 'storage'
            ? 'removed in Home Assistant; import the deletion with `hactl sync pull --accept-deletion`'
            : 'removed in Home Assistant; sync does not import deletions';
      } else {
        outcome = drift(baseline ?? null, fingerprint, live.semantic);
        if (outcome === 'local-only') {
          const candidate =
            desired.type === 'absent' ? 'delete' : live.state === 'absent' ? 'create' : 'update';
          try {
            issues = await validateKindWrite(sync.io, ref, candidate, desired);
            operation = candidate;
            blocked =
              (issues.length > 0 ? 'unknown references' : undefined) ??
              (pruned === true && kindFamily(ref) === 'component'
                ? await componentEntriesBlock(sync, ref.id)
                : undefined);
          } catch (error) {
            outcome = error instanceof ConflictError ? 'divergent' : 'unavailable';
            blocked = causeMessage(error);
          }
        } else if (outcome === 'divergent' && pruned === true) {
          blocked = `changed in Home Assistant since the last sync: restore the entry and run \`hactl sync pull ${kind} ${id}\`, or stop managing it with \`hactl sync release ${kind} ${id}\``;
        }
      }
      const item: PlanItem = {
        ...ref,
        outcome,
        expected: live.state === 'unavailable' ? 'unavailable' : live.hash,
        desired: fingerprint,
        ...(operation === undefined ? {} : { operation }),
        ...(blocked === undefined ? {} : { blocked: true }),
        ...(pruned === true ? { pruned: true } : {})
      };
      items.push(item);
      review.push({
        ...ref,
        outcome,
        operation,
        blocked,
        ...(pruned === true ? { pruned: true } : {}),
        ...(issues.length === 0 ? {} : { issues }),
        changes: live.state === 'unavailable' ? [] : reviewChanges(ref, live, desired, active.token)
      });
    }
    /* eslint-enable no-await-in-loop */
    await save(planPath(folder, plan.id), { ...plan, items });
    const outcomeCounts: Record<string, number> = {};
    const operationCounts: Record<string, number> = {};
    const rows = review.map((item) => {
      outcomeCounts[item.outcome] = (outcomeCounts[item.outcome] ?? 0) + 1;
      if (item.operation !== undefined) {
        operationCounts[item.operation] = (operationCounts[item.operation] ?? 0) + 1;
      }
      const changes = item.changes as unknown;
      const files = (changes ?? {}) as Record<'added' | 'changed' | 'removed', unknown[]>;
      return {
        kind: item.kind,
        id: item.id,
        outcome: item.outcome,
        operation: item.operation,
        blocked: item.blocked,
        ...(item.pruned === true ? { pruned: true } : {}),
        changes: Array.isArray(changes)
          ? changes.length
          : files.added.length + files.changed.length + files.removed.length
      };
    });
    printJson(
      context,
      redactData(
        {
          planId: plan.id,
          context: plan.context,
          url: plan.url,
          note: 'Redacted review, not a deployable export.',
          ...(summary
            ? { counts: { outcomes: outcomeCounts, operations: operationCounts }, outcomes: rows }
            : { outcomes: review })
        },
        active.token
      )
    );
  });
}

async function requireLive(sync: Sync, item: PlanItem) {
  const live = await readLive(sync.io, item);
  if (live.state === 'unavailable' || live.hash !== item.expected) {
    throw new ConflictError(
      `${item.kind} "${item.id}" no longer matches the reviewed live state`,
      newPlan
    );
  }
  return live;
}

function containsLiteral(value: unknown, literal: string): boolean {
  if (typeof value === 'string') return value.includes(literal);
  if (Array.isArray(value)) return value.some((item: unknown) => containsLiteral(item, literal));
  return (
    isObject(value) &&
    Object.entries(value).some(
      ([key, item]) => key.includes(literal) || containsLiteral(item, literal)
    )
  );
}

function checkPreimage(sync: Sync, live: unknown) {
  const token = sync.active.token.reveal();
  if (live !== null && live !== undefined && token !== '' && containsLiteral(live, token)) {
    throw new HaError(
      'stored config contains the active token. No preimage or HA write is allowed'
    );
  }
}

async function recoverApply(sync: Sync, pending: Journal[]) {
  const { folder, enrollment } = sync;
  /* eslint-disable no-await-in-loop -- Persist verification before advancing each baseline. */
  for (const journal of pending) {
    for (const op of journal.operations) {
      if (op.outcome === 'in-flight' || op.outcome === 'unknown') {
        const live = await readLive(sync.io, op);
        op.outcome =
          live.state !== 'unavailable' && live.semantic === op.desired ? 'verified' : 'unknown';
        if (op.outcome === 'verified' && kindFamily(op) === 'component') {
          op.restartRequired = true;
        }
        // Baseline advances to live so the next plan finishes the write; components only on verified.
        if (
          op.outcome === 'unknown' &&
          live.state !== 'unavailable' &&
          kindFamily(op) !== 'component'
        ) {
          await recordBaseline(folder, enrollment, op, live.semantic);
        }
        await save(journalPath(folder, journal.id), journal);
      }
      if (op.outcome === 'verified') await recordBaseline(folder, enrollment, op, op.desired);
    }
    await save(enrollmentPath(folder, enrollment.root), { ...enrollment, revision: randomUUID() });
    journal.phase = journal.phase === 'preflight' ? 'refused' : 'halted';
    delete journal.needsReconciliation;
    await save(journalPath(folder, journal.id), journal);
  }
  /* eslint-enable no-await-in-loop */
}

async function preflight(sync: Sync, workspace: Workspace, plan: Plan, journal: Journal) {
  if (
    plan.normalization !== 1 ||
    plan.input !== workspace.digest ||
    plan.baseline !== lineage(sync.enrollment)
  ) {
    throw new ConflictError(
      'workspace inputs or accepted baselines changed since planning',
      newPlan
    );
  }
  const expected = expectedItems(workspace, sync.enrollment);
  if (plan.items.length !== expected.length)
    throw new ConflictError('plan inputs no longer match', newPlan);
  /* eslint-disable no-await-in-loop -- Refuse on the first failed precondition, before dispatch. */
  for (const [index, item] of plan.items.entries()) {
    const wanted = expected[index]!;
    const desired = wanted.desired;
    if (keyOf(item) !== keyOf(wanted.ref) || semanticOf(wanted.ref, desired) !== item.desired) {
      throw new ConflictError('plan inputs no longer match', newPlan);
    }
    if (item.blocked || item.outcome === 'divergent' || item.outcome === 'unavailable') {
      throw new ConflictError(`the plan is blocked by ${item.kind} "${item.id}"`, newPlan);
    }
    if (desired.type === 'body' && hasRedactionPlaceholder(desired.body)) {
      throw new ConflictError('desired body contains a redaction placeholder', newPlan);
    }
    const live = await requireLive(sync, item);
    if (item.operation === undefined) continue;
    if (
      item.operation === 'delete' &&
      (wanted.pruned !== true || !Object.hasOwn(sync.enrollment.baseline, keyOf(item)))
    ) {
      throw new ConflictError('delete requires prior enrolled ownership', newPlan);
    }
    try {
      checkPreimage(sync, live.body);
      if ((await validateKindWrite(sync.io, item, item.operation, desired)).length !== 0) {
        throw new ConflictError(`unknown references in ${item.kind} "${item.id}"`, newPlan);
      }
    } catch (error) {
      journal.operations.find((op) => keyOf(op) === keyOf(item))!.outcome = 'failed';
      throw error;
    }
  }
  /* eslint-enable no-await-in-loop */
}

async function executeWrite(
  sync: Sync,
  journal: Journal,
  item: PlanItem,
  op: JournalOperation,
  index: number,
  desired: Desired,
  onDispatch: () => void
) {
  if (kindFamily(item) === 'component') {
    return executeComponentWrite(sync, journal, item, op, index, desired, onDispatch);
  }
  const { context, active, folder, enrollment } = sync;
  const path = journalPath(folder, journal.id);
  const body = desired.type === 'body' ? desired.body : null;
  let current;
  try {
    current = await requireLive(sync, item);
    if (op.operation === 'create' && isConfigKind(op.kind)) {
      const kind = op.kind;
      await withHa(
        sync.context,
        ({ session }) => rejectYamlCollision(session, active.token, kind, op.id),
        sync.active
      );
      current = await requireLive(sync, item);
    }
    checkPreimage(sync, current.body);
    if (current.body !== null) {
      await save(preimagePath(folder, journal.id, index), {
        version: 1,
        kind: op.kind,
        id: op.id,
        config: current.body
      });
    }
    await requireLive(sync, item);
  } catch (error) {
    op.outcome = 'failed';
    await save(path, journal);
    throw error;
  }
  op.outcome = 'in-flight';
  await save(path, journal);
  onDispatch();
  let rejected: { error: unknown } | undefined;
  const live =
    kindFamily(item) === 'storage'
      ? await persistStorage(
          sync,
          item,
          op.operation,
          desired,
          current.state === 'present' ? current.item : undefined,
          (error) => {
            rejected = { error };
          }
        )
      : await persistEditorConfig(
          context.fetch,
          active,
          isConfigKind(op.kind) ? op.kind : 'script',
          op.id,
          body === null ? { delete: true } : { body },
          () => readLive(sync.io, op),
          (error) => {
            rejected = { error };
          }
        );
  if (live.state !== 'unavailable' && live.semantic === op.desired) {
    op.outcome = 'verified';
    await save(path, journal);
    await recordBaseline(folder, enrollment, op, op.desired);
    if (rejected === undefined) return;
    journal.phase = 'halted';
    await save(path, journal);
    throw rejected.error;
  }
  const rejection: Error | undefined =
    rejected?.error instanceof Error ? rejected.error : undefined;
  const refused =
    rejection instanceof AdminRequiredError ||
    rejection instanceof UnauthorizedError ||
    (rejection instanceof HaError &&
      / returned HTTP (400|403|404|405|409|422)$/.test(rejection.message));
  op.outcome =
    refused || (live.state !== 'unavailable' && rejected === undefined) ? 'failed' : 'unknown';
  if (op.outcome === 'unknown') journal.needsReconciliation = true;
  if (live.state !== 'unavailable' && kindFamily(item) !== 'component') {
    await recordBaseline(folder, enrollment, item, live.semantic);
  }
  await save(path, journal);
  throw rejected?.error ?? new HaError('config persistence could not be verified');
}

async function persistStorage(
  sync: Sync,
  item: PlanItem,
  operation: Operation,
  desired: Desired,
  stored: StoredItem | undefined,
  onDispatchError: (error: unknown) => void
) {
  const adapter = storageAdapterOf(item)!;
  try {
    const session = await sync.io.session();
    if (operation === 'create') {
      await adapter.checkCollision(session, sync.active.token, item.id);
      await adapter.create(session, sync.active, item.id, storageDesired(item, desired));
    } else if (operation === 'delete') {
      await adapter.delete(session, sync.active, stored!, item.id);
    } else {
      await adapter.update(session, sync.active, stored!, item.id, storageDesired(item, desired));
    }
  } catch (error) {
    onDispatchError(error);
  }
  return readLive(sync.io, item);
}

/** The plan/apply block while an integration entry still uses the component domain. */
async function componentEntriesBlock(sync: Sync, domain: string): Promise<string | undefined> {
  const session = await sync.io.session();
  const using = (await readHa(session, sync.active.token, 'configEntries'))
    .filter((entry) => entry.domain === domain)
    .map((entry) => entry.entry_id);
  if (using.length === 0) return undefined;
  const commands = using.map((id) => `\`hactl integration delete ${id}\``).join(', ');
  return `an integration entry still uses custom component "${domain}": remove it first with ${commands}`;
}

async function executeComponentWrite(
  sync: Sync,
  journal: Journal,
  item: PlanItem,
  op: JournalOperation,
  index: number,
  desired: Desired,
  onDispatch: () => void
) {
  const { context, active, folder, enrollment } = sync;
  const path = journalPath(folder, journal.id);
  const { token } = active;
  if (desired.type !== 'tree' && desired.type !== 'absent') {
    throw new ConflictError('component desired state is not a tree');
  }
  const manifest =
    desired.type === 'tree' ? desired.manifest : ({ absent: true } satisfies ComponentManifest);
  const files = desired.type === 'tree' ? desired.files : new Map<string, Buffer>();
  const scope = componentScope(active.context, item.id);
  let liveTree: ComponentManifest;
  try {
    const current = await requireLive(sync, item);
    liveTree = current.state === 'present' ? (current.body as PresentManifest) : { absent: true };
  } catch (error) {
    op.outcome = 'failed';
    await save(path, journal);
    throw error;
  }
  const diff = diffManifests(manifest, liveTree);
  const written = [...diff.added, ...diff.changed];
  const result = await pushComponent({
    ssh: context.ssh,
    scope,
    domain: item.id,
    token,
    desired: manifest,
    bytes: async () =>
      new Map(written.map((relpath) => [relpath, files.get(relpath)!] as [string, Buffer])),
    live: liveTree,
    removeOmitted: true,
    expected: async () => {
      const current = await requireLive(sync, item);
      return current.state === 'absent' ? 'absent' : current.hash;
    },
    expectedRoot: enrollment.route?.configRoot,
    now: context.now(),
    saveBackup: async (backedUp, removed) => {
      const dir = preimageDirPath(folder, journal.id, index);
      await save(join(dir, 'manifest.json'), {
        version: 1,
        context: active.context.name,
        target: scope.target,
        install: scope.install,
        domain: item.id,
        manifest: liveTree,
        createdAt: context.now().toISOString(),
        replaced: diff.changed,
        removed
      });
      for (const [relpath, body] of backedUp) {
        const file = join(dir, 'files', ...relpath.split('/'));
        // eslint-disable-next-line no-await-in-loop -- Private modes per file; order keeps failures simple.
        await privateDir(dirname(file));
        // eslint-disable-next-line no-await-in-loop
        await replaceBytes(file, body, true);
      }
      return undefined;
    },
    beforeDispatch: async () => {
      if (desired.type === 'absent') {
        const inUse = await componentEntriesBlock(sync, item.id);
        if (inUse !== undefined) throw new ConflictError(inUse, newPlan);
      }
      op.outcome = 'in-flight';
      await save(path, journal);
      onDispatch();
    },
    unverifiedHint:
      'Inspect the journal with `hactl sync journal`. The component may be partially updated.'
  });
  if (result.type === 'verified') {
    op.outcome = 'verified';
    op.restartRequired = true;
    await save(path, journal);
    await recordBaseline(folder, enrollment, op, op.desired);
    return;
  }
  op.outcome = result.type === 'refused' ? 'failed' : 'unknown';
  if (result.type === 'unverified') journal.needsReconciliation = true;
  await save(path, journal);
  throw result.error;
}

class SyncApplyError extends HactlError {
  readonly code: HactlError['code'];

  constructor(error: unknown, journal: Journal, active: ActiveContext) {
    const restart = journal.operations.some((op) => op.restartRequired === true)
      ? 'A verified custom component change requires a restart. '
      : '';
    super(
      redactText(causeMessage(error), active.token),
      `${restart}Inspect the journal with \`hactl sync journal ${journal.id}\`. ${newPlan}`
    );
    this.code = error instanceof HactlError ? error.code : 'ha_error';
  }
}

export async function applySync(context: HactlContext, id: string, approval: string) {
  if (id !== approval) throw new ConflictError('approval must match the sync plan ID');
  privateId(id);
  await withEnrollment(context, async (sync) => {
    const { folder, enrollment, active } = sync;
    const plan = await load<Plan>(planPath(folder, id));
    if (plan === undefined) throw new NotFoundError('sync plan does not exist');
    if (plan.id !== id || plan.enrollment !== enrollment.id || !sameTarget(plan, enrollment)) {
      throw new ConflictError('plan is not bound to this workspace enrollment', newPlan);
    }
    const pending = await enrollmentJournals(folder, enrollment.id);
    const journal: Journal = {
      version: 1,
      id: randomUUID(),
      planId: id,
      enrollment: enrollment.id,
      context: enrollment.context,
      url: enrollment.url,
      phase: 'preflight',
      operations: plan.items.flatMap((item) =>
        item.operation === undefined
          ? []
          : [
              {
                kind: item.kind,
                id: item.id,
                operation: item.operation,
                desired: item.desired,
                outcome: 'unattempted'
              }
            ]
      )
    };
    const path = journalPath(folder, journal.id);
    await save(path, journal);
    let dispatched = false;
    try {
      if (pending.length > 0) {
        await recoverApply(sync, pending);
        throw new ConflictError(
          `reconciled an interrupted apply: inspect journal "${pending[0]!.id}"`
        );
      }
      const workspace = await workspaceOf(sync).catch((error: unknown) => {
        if (error instanceof ConfigError)
          throw new ConflictError('workspace inputs changed since planning', newPlan);
        throw error;
      });
      await preflight(sync, workspace, plan, journal);
      if ((await readWorkspace(workspace.root).catch(() => undefined))?.digest !== plan.input) {
        throw new ConflictError('workspace inputs changed during preflight', newPlan);
      }
      journal.phase = 'applying';
      await save(path, journal);
      const expected = expectedItems(workspace, enrollment);
      let index = 0;
      /* eslint-disable no-await-in-loop -- Verify and journal each operation before continuing. */
      for (const [itemIndex, item] of plan.items.entries()) {
        if (item.operation === undefined) continue;
        const op = journal.operations[index]!;
        try {
          await executeWrite(sync, journal, item, op, index++, expected[itemIndex]!.desired, () => {
            dispatched = true;
          });
        } catch (error) {
          if (op.outcome === 'in-flight' || op.outcome === 'verified') throw error;
          journal.phase = dispatched ? 'halted' : 'refused';
          await save(path, journal);
          throw error;
        }
      }
      try {
        for (const item of plan.items) {
          if (item.outcome !== 'converged') continue;
          if ((await readWorkspace(workspace.root).catch(() => undefined))?.digest !== plan.input) {
            throw new ConflictError(
              'workspace inputs changed before accepting convergence',
              newPlan
            );
          }
          await requireLive(sync, item);
          await recordBaseline(folder, enrollment, item, item.desired);
        }
      } catch (error) {
        journal.phase = dispatched ? 'halted' : 'refused';
        await save(path, journal);
        throw error;
      }
      /* eslint-enable no-await-in-loop */
      journal.phase = 'completed';
      await save(path, journal);
    } catch (error) {
      if (journal.phase === 'preflight') {
        journal.phase = 'refused';
        await save(path, journal);
      }
      throw new SyncApplyError(error, journal, active);
    }
    printJson(
      context,
      redactData(
        {
          journalId: journal.id,
          planId: id,
          phase: journal.phase,
          persistenceVerified: true,
          restartRequired: journal.operations.some(
            (op) => op.outcome === 'verified' && op.restartRequired === true
          )
        },
        active.token
      )
    );
  });
}

export async function inspectJournal(context: HactlContext, id: string) {
  const journal = await load<Journal>(journalPath(syncFolder(context), privateId(id)));
  if (journal === undefined) throw new NotFoundError('sync journal does not exist');
  printJson(
    context,
    redactData({
      journalId: journal.id,
      planId: journal.planId,
      context: journal.context,
      url: journal.url,
      phase: journal.phase,
      operations: journal.operations.map((op) => ({
        kind: op.kind,
        id: op.id,
        operation: op.operation,
        outcome: op.outcome === 'in-flight' ? 'unknown' : op.outcome,
        restartRequired: op.restartRequired
      }))
    })
  );
}
