import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { resolveActiveContext, type ActiveContext } from './active.ts';
import { causeMessage } from './cause.ts';
import { liveReferences, rejectYamlCollision, unknownRefs } from './commands/config-refs.ts';
import {
  configDiff,
  configHash,
  comparableConfigs,
  persistEditorConfig,
  readEditorConfig,
  referencesOf
} from './config-store.ts';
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
import {
  hasRedactionPlaceholder,
  hideEditorServiceCodes,
  redactData,
  redactKnownError,
  redactText
} from './redact.ts';
import {
  enrollmentJournals,
  enrollmentPath,
  intentPath,
  journalPath,
  load,
  locked,
  planPath,
  preimagePath,
  privateId,
  remove,
  replaceBytes,
  save,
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
  jsonBytes,
  keyOf,
  manifestBytes,
  manifestName,
  object,
  readWorkspace,
  requireFreeFile,
  requireSameFile,
  type Body,
  type Entry,
  type Fingerprint,
  type Resource,
  type Workspace
} from './sync-workspace.ts';
import { openHa, type HaSession } from './ws.ts';

const newPlan = 'Run `hactl sync plan` and review its output before approving another apply.';
const repair =
  'Inspect the local manifest and body files and restore the intended export before retrying.';
const sameTarget = (a: Target, b: Target) => a.context === b.context && a.url === b.url;
const targetOf = (active: ActiveContext): Target => ({
  context: active.context.name,
  url: baseUrl(active.context)
});
const targetOutput = ({ context, url }: Target): Target => ({ context, url });
const lineage = ({ revision, baseline }: Enrollment) => configHash([revision, baseline]);

function normalized({ kind, id }: Resource, body: Body): unknown {
  const input = { ...body };
  if (kind !== 'script' && Object.hasOwn(input, 'id')) {
    if (input['id'] !== id) throw new ConfigError('editor body ID does not match its sync entry');
    delete input['id'];
  }
  if (kind === 'automation') {
    for (const key of ['trigger', 'condition', 'action']) {
      if (Object.hasOwn(input, key) && Object.hasOwn(input, `${key}s`)) {
        throw new ConfigError(`automation body cannot contain both "${key}" and "${key}s"`);
      }
    }
  }
  return comparableConfigs(kind, {}, input)[1];
}

function semantic(ref: Resource, body: Body | null): Fingerprint {
  return body === null ? null : configHash(normalized(ref, body));
}

function desired(workspace: Workspace, entry: Entry): Body | null {
  return 'file' in entry ? workspace.files.get(entry.file)!.body : null;
}

type Live =
  | {
      readonly state: 'present';
      readonly body: Body;
      readonly hash: string;
      readonly semantic: string;
    }
  | { readonly state: 'absent'; readonly body: null; readonly hash: null; readonly semantic: null }
  | { readonly state: 'unavailable'; readonly error: unknown };

async function readLive(
  context: HactlContext,
  active: ActiveContext,
  ref: Resource
): Promise<Live> {
  try {
    const body = await readEditorConfig(context.fetch, active, ref.kind, ref.id);
    return body === null
      ? { state: 'absent', body: null, hash: null, semantic: null }
      : { state: 'present', body, hash: configHash(body), semantic: semantic(ref, body)! };
  } catch (error) {
    return { state: 'unavailable', error };
  }
}

async function setBaseline(
  folder: string,
  enrollment: Enrollment,
  ref: Resource,
  value: Fingerprint
) {
  enrollment.baseline[keyOf(ref)] = value;
  await save(enrollmentPath(folder, enrollment.root), enrollment);
}

async function recoverLocal(folder: string, enrollment: Enrollment, workspace: Workspace) {
  const path = intentPath(folder, enrollment.id);
  const intent = await load<Intent>(path);
  if (intent === undefined) return;
  if (workspace.digest !== intent.result) {
    throw new ConflictError('an interrupted sync export needs local repair', repair);
  }
  if (intent.absentFile !== undefined) await requireFreeFile(workspace.root, intent.absentFile);
  await setBaseline(folder, enrollment, intent.resource, intent.value);
  await remove(path);
}

interface Sync {
  readonly context: HactlContext;
  readonly active: ActiveContext;
  readonly folder: string;
  readonly enrollment: Enrollment;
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
          'Confirm the target with `hactl sync enroll <context> <url>`; use --replace to change enrollment.'
        );
      }
      await locked(folder, targetLock(target), () => run({ context, active, folder, enrollment }));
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
          'workspace is already enrolled for a different target; use --replace'
        );
      }
      if (enrollment === undefined || replace) {
        enrollment = {
          version: 1,
          root,
          id: randomUUID(),
          revision: randomUUID(),
          ...selected,
          baseline: {}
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

export async function exportConfig(
  context: HactlContext,
  ref: Resource,
  mode: 'adopt' | 'pull',
  acceptDeletion = false
) {
  await withEnrollment(context, async (sync) => {
    const { active, enrollment, folder } = sync;
    const workspace = await workspaceOf(sync);
    const key = keyOf(ref);
    const original = workspace.entries.find((entry) => keyOf(entry) === key);
    const baseline = enrollment.baseline[key];
    if (mode === 'adopt' && original !== undefined) {
      throw new ConflictError('adopt will not overwrite an existing manifest entry');
    }
    if (mode === 'pull' && (original === undefined || baseline === undefined)) {
      throw new ConflictError('pull needs an explicitly owned resource with an accepted baseline');
    }
    if (original !== undefined && semantic(ref, desired(workspace, original)) !== baseline) {
      throw new ConflictError('pull will not replace local edits');
    }
    const live = await readLive(context, active, ref);
    if (live.state === 'unavailable') throw live.error;
    if (mode === 'adopt' && live.state === 'absent') {
      throw new NotFoundError('no editor-managed config to adopt');
    }
    if (mode === 'pull' && live.semantic === baseline) {
      throw new ConflictError('pull requires HA-only drift');
    }
    if (live.state === 'absent' && !acceptDeletion) {
      throw new ConflictError(
        'HA deleted this config; pass --accept-deletion to import its absence'
      );
    }
    const shown = redactData(hideEditorServiceCodes(live.body), active.token);
    if (!isDeepStrictEqual(shown, live.body) || hasRedactionPlaceholder(live.body)) {
      throw new ConflictError(
        'shared redaction would prevent a deployable export; no local body or baseline was written',
        'Remove credentials or redaction placeholders from the HA config before exporting.'
      );
    }
    const file =
      original !== undefined && 'file' in original ? original.file : `${ref.kind}-${ref.id}.json`;
    const entry: Entry = live.body === null ? { ...ref, delete: true } : { ...ref, file };
    const entries =
      original === undefined
        ? [...workspace.entries, entry]
        : workspace.entries.map((item) => (item === original ? entry : item));
    const manifest =
      original !== undefined && 'file' in original && 'file' in entry
        ? workspace.manifest
        : manifestBytes(entries);
    const files = new Map(workspace.files);
    const create = original === undefined || !('file' in original);
    if (live.body !== null) {
      if (create) {
        if (files.has(file)) throw new ConflictError('another entry already uses the export path');
        await requireFreeFile(workspace.root, file);
      }
      files.set(file, { bytes: jsonBytes(live.body), body: live.body });
    }
    const intent: Intent = {
      version: 1,
      resource: ref,
      result: inputDigest(manifest, entries, files),
      value: live.semantic,
      ...(live.body === null ? { absentFile: file } : {})
    };
    if ((await readWorkspace(workspace.root)).digest !== workspace.digest) {
      throw new ConflictError('workspace changed during export');
    }
    await save(intentPath(folder, enrollment.id), intent);
    if ((await readWorkspace(workspace.root)).digest !== workspace.digest) {
      throw new ConflictError('workspace changed during export', repair);
    }
    if (live.body !== null)
      await replaceBytes(join(workspace.root, file), files.get(file)!.bytes, create);
    if (manifest !== workspace.manifest)
      await replaceBytes(join(workspace.root, manifestName), manifest);
    if (live.body === null) {
      await requireSameFile(workspace.root, file, workspace.files.get(file)!.bytes);
      await remove(join(workspace.root, file));
    }
    await recoverLocal(folder, enrollment, await readWorkspace(workspace.root));
    printJson(
      context,
      redactData(
        { ...ref, operation: mode, ...(live.body === null ? { deleted: true } : { file }) },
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

async function withHa<T>(sync: Sync, run: (session: HaSession) => Promise<T>): Promise<T> {
  const session = await openHa(sync.context.connect, sync.active);
  try {
    return await run(session);
  } finally {
    session.close();
  }
}

async function validateWrite(sync: Sync, ref: Resource, operation: Operation, body: Body | null) {
  if (body === null) return [];
  if (hasRedactionPlaceholder(body))
    throw new ConflictError('desired body contains a redaction placeholder');
  const refs = referencesOf(body);
  if (operation !== 'create' && refs.length === 0) return [];
  return withHa(sync, async (session) => {
    const { token } = sync.active;
    if (operation === 'create') await rejectYamlCollision(session, token, ref.kind, ref.id);
    return refs.length === 0 ? [] : unknownRefs(refs, await liveReferences(session, token));
  });
}

export async function planSync(context: HactlContext) {
  await withEnrollment(context, async (sync) => {
    const { active, enrollment, folder } = sync;
    const workspace = await workspaceOf(sync);
    const plan: Plan = {
      version: 1,
      normalization: 1,
      ...targetOutput(enrollment),
      id: randomUUID(),
      enrollment: enrollment.id,
      input: workspace.digest,
      baseline: lineage(enrollment),
      items: []
    };
    const items: PlanItem[] = [];
    const review = [];
    /* eslint-disable no-await-in-loop -- Bound HA reads and retain manifest order. */
    for (const entry of workspace.entries) {
      const { kind, id } = entry;
      const ref = { kind, id };
      const body = desired(workspace, entry);
      const fingerprint = semantic(ref, body);
      const live = await readLive(context, active, ref);
      const baseline = enrollment.baseline[keyOf(entry)];
      let outcome: Outcome;
      let operation: Operation | undefined;
      let blocked: string | undefined;
      let issues: Awaited<ReturnType<typeof validateWrite>> = [];
      if (live.state === 'unavailable') {
        outcome = 'unavailable';
        blocked = causeMessage(live.error);
      } else if (baseline === undefined && (body === null || live.state === 'present')) {
        outcome = 'divergent';
        blocked =
          body === null
            ? 'delete requires prior enrolled ownership'
            : 'existing config must be adopted';
      } else {
        outcome = drift(baseline ?? null, fingerprint, live.semantic);
        if (outcome === 'local-only') {
          const candidate =
            body === null ? 'delete' : live.state === 'absent' ? 'create' : 'update';
          try {
            issues = await validateWrite(sync, ref, candidate, body);
            operation = candidate;
            if (issues.length > 0) blocked = 'unknown references';
          } catch (error) {
            outcome = error instanceof ConflictError ? 'divergent' : 'unavailable';
            blocked = causeMessage(error);
          }
        }
      }
      const item: PlanItem = {
        ...ref,
        outcome,
        expected: live.state === 'unavailable' ? 'unavailable' : live.hash,
        desired: fingerprint,
        ...(operation === undefined ? {} : { operation }),
        ...(blocked === undefined ? {} : { blocked: true })
      };
      items.push(item);
      review.push({
        ...ref,
        outcome,
        operation,
        blocked,
        ...(issues.length === 0 ? {} : { issues }),
        changes:
          live.state === 'unavailable'
            ? []
            : configDiff(
                live.body === null ? {} : normalized(ref, live.body),
                body === null ? {} : normalized(ref, body),
                active.token,
                hideEditorServiceCodes
              )
      });
    }
    /* eslint-enable no-await-in-loop */
    await save(planPath(folder, plan.id), { ...plan, items });
    printJson(
      context,
      redactData(
        {
          planId: plan.id,
          ...targetOutput(plan),
          note: 'Redacted review, not a deployable export.',
          outcomes: review
        },
        active.token
      )
    );
  });
}

async function requireLive(sync: Sync, item: PlanItem) {
  const live = await readLive(sync.context, sync.active, item);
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
    object(value) &&
    Object.entries(value).some(
      ([key, item]) => key.includes(literal) || containsLiteral(item, literal)
    )
  );
}

function checkPreimage(sync: Sync, live: Body | null) {
  const token = sync.active.token.reveal();
  if (live !== null && token !== '' && containsLiteral(live, token)) {
    throw new ConflictError(
      'stored config contains the active token; no preimage or HA write is allowed'
    );
  }
}

function journalRef(operation: JournalOperation): Resource {
  return { kind: operation.kind, id: operation.id };
}

async function recoverApply(sync: Sync, pending: Journal[]) {
  const { folder, enrollment } = sync;
  /* eslint-disable no-await-in-loop -- Persist verification before advancing each baseline. */
  for (const journal of pending) {
    for (const op of journal.operations) {
      if (op.outcome === 'in-flight' || op.outcome === 'unknown') {
        const live = await readLive(sync.context, sync.active, op);
        op.outcome =
          live.state !== 'unavailable' && live.semantic === op.desired ? 'verified' : 'unknown';
        await save(journalPath(folder, journal.id), journal);
      }
      if (op.outcome === 'verified') await setBaseline(folder, enrollment, op, op.desired);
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
  if (plan.items.length !== workspace.entries.length)
    throw new ConflictError('plan inputs no longer match', newPlan);
  /* eslint-disable no-await-in-loop -- Refuse on the first failed precondition, before dispatch. */
  for (const [index, item] of plan.items.entries()) {
    const entry = workspace.entries[index]!;
    const body = desired(workspace, entry);
    if (keyOf(item) !== keyOf(entry) || semantic(entry, body) !== item.desired) {
      throw new ConflictError('plan inputs no longer match', newPlan);
    }
    if (item.blocked || item.outcome === 'divergent' || item.outcome === 'unavailable') {
      throw new ConflictError(`the plan is blocked by ${item.kind} "${item.id}"`, newPlan);
    }
    if (body !== null && hasRedactionPlaceholder(body)) {
      throw new ConflictError('desired body contains a redaction placeholder', newPlan);
    }
    const live = await requireLive(sync, item);
    if (item.operation === undefined) continue;
    if (
      item.operation === 'delete' &&
      (body !== null || !Object.hasOwn(sync.enrollment.baseline, keyOf(item)))
    ) {
      throw new ConflictError(
        'delete requires explicit deletion and prior enrolled ownership',
        newPlan
      );
    }
    try {
      checkPreimage(sync, live.body);
      if ((await validateWrite(sync, item, item.operation, body)).length !== 0) {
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
  body: Body | null,
  onDispatch: () => void
) {
  const { context, active, folder, enrollment } = sync;
  const path = journalPath(folder, journal.id);
  let current;
  try {
    current = await requireLive(sync, item);
    if (op.operation === 'create') {
      await withHa(sync, (session) => rejectYamlCollision(session, active.token, op.kind, op.id));
      current = await requireLive(sync, item);
    }
    checkPreimage(sync, current.body);
    if (current.body !== null) {
      await save(preimagePath(folder, journal.id, index), {
        version: 1,
        ...journalRef(op),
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
  const live = await persistEditorConfig(
    context.fetch,
    active,
    op.kind,
    op.id,
    body === null ? { delete: true } : { body },
    () => readLive(context, active, op),
    (error) => {
      rejected = { error };
    }
  );
  if (live.state !== 'unavailable' && live.semantic === op.desired) {
    op.outcome = 'verified';
    await save(path, journal);
    await setBaseline(folder, enrollment, op, op.desired);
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
  await save(path, journal);
  throw rejected?.error ?? new HaError('editor persistence could not be verified');
}

class SyncApplyError extends HactlError {
  readonly code: HactlError['code'];

  constructor(error: unknown, id: string, active: ActiveContext) {
    super(
      redactText(causeMessage(error), active.token),
      `Inspect the journal with \`hactl sync journal ${id}\`. ${newPlan}`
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
      ...targetOutput(enrollment),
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
          `reconciled an interrupted apply; inspect journal "${pending[0]!.id}"`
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
      let index = 0;
      /* eslint-disable no-await-in-loop -- Verify and journal each operation before continuing. */
      for (const [entryIndex, item] of plan.items.entries()) {
        if (item.operation === undefined) continue;
        const op = journal.operations[index]!;
        try {
          await executeWrite(
            sync,
            journal,
            item,
            op,
            index++,
            desired(workspace, workspace.entries[entryIndex]!),
            () => {
              dispatched = true;
            }
          );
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
          await setBaseline(folder, enrollment, item, item.desired);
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
      throw new SyncApplyError(error, journal.id, active);
    }
    printJson(
      context,
      redactData(
        { journalId: journal.id, planId: id, phase: journal.phase, persistenceVerified: true },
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
      ...targetOutput(journal),
      phase: journal.phase,
      operations: journal.operations.map((op) => ({
        kind: op.kind,
        id: op.id,
        operation: op.operation,
        outcome: op.outcome === 'in-flight' ? 'unknown' : op.outcome
      }))
    })
  );
}
