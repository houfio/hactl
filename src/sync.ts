import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { resolveActiveContext, type ActiveContext } from './active.ts';
import { causeMessage } from './cause.ts';
import { rejectYamlCollision } from './commands/config-refs.ts';
import {
  componentScope,
  diffManifests,
  localManifest,
  pushComponent,
  type ComponentManifest,
  type PresentManifest
} from './components.ts';
import { configHash, isConfigKind, persistEditorConfig } from './config-store.ts';
import { printJson, type HactlContext } from './context.ts';
import { baseUrl } from './contexts.ts';
import { saveDashboardBody } from './dashboards.ts';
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
import { isNotFound } from './json-file.ts';
import { hasRedactionPlaceholder, redactData, redactKnownError, redactText } from './redact.ts';
import { locked, privateDir, remove, replaceBytes, save } from './state-files.ts';
import {
  desiredOf,
  exportLive,
  kindFamily,
  liveIO,
  planBlocked,
  readLive,
  reviewChanges,
  semanticOf,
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

const journalRef = (op: { readonly kind: Resource['kind']; readonly id: string }): Resource => ({
  kind: op.kind,
  id: op.id
});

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
          'Confirm the target with `hactl sync enroll <context> <url>`; use --replace to change enrollment.'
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

export async function exportConfig(
  context: HactlContext,
  ref: Resource,
  mode: 'adopt' | 'pull',
  acceptDeletion = false
) {
  await withEnrollment(context, async (sync) => {
    const { active, enrollment, folder, io } = sync;
    const workspace = await workspaceOf(sync);
    const key = keyOf(ref);
    const original = workspace.entries.find((entry) => keyOf(entry) === key);
    const baseline = enrollment.baseline[key];
    const family = kindFamily(ref);
    if (mode === 'adopt' && original !== undefined) {
      throw new ConflictError('adopt will not overwrite an existing manifest entry');
    }
    if (mode === 'pull' && (original === undefined || baseline === undefined)) {
      throw new ConflictError('pull needs an explicitly owned resource with an accepted baseline');
    }
    if (acceptDeletion && family !== 'editor') {
      throw new UsageError('--accept-deletion only applies to editor configs');
    }
    if (original !== undefined && semanticOf(ref, desiredOf(workspace, original)) !== baseline) {
      throw new ConflictError('pull will not replace local edits');
    }
    const live = await readLive(io, ref);
    if (live.state === 'unavailable') throw live.error;
    if (mode === 'adopt' && live.state === 'absent') {
      throw new NotFoundError(
        family === 'editor' ? 'no editor-managed config to adopt' : `no live ${ref.kind} to adopt`
      );
    }
    if (mode === 'pull' && live.semantic === baseline) {
      throw new ConflictError('pull requires HA-only drift');
    }
    if (live.state === 'absent') {
      if (family !== 'editor') {
        throw new ConflictError('sync does not import deletions');
      }
      if (!acceptDeletion) {
        throw new ConflictError(
          'HA deleted this config; pass --accept-deletion to import its absence'
        );
      }
    }
    const source =
      original === undefined
        ? undefined
        : 'file' in original
          ? original.file
          : 'dir' in original
            ? original.dir
            : undefined;
    const payload =
      live.state === 'absent'
        ? ({ type: 'delete', file: source as string } as const)
        : await exportLive(io, ref, live, source);
    const entry: Entry =
      payload.type === 'delete'
        ? { ...ref, delete: true }
        : payload.type === 'dir'
          ? { ...ref, dir: payload.dir }
          : { ...ref, file: payload.file };
    const entries =
      original === undefined
        ? [...workspace.entries, entry]
        : workspace.entries.map((item) => (item === original ? entry : item));
    const manifest = manifestBytes(entries);
    const files = new Map(workspace.files);
    const dirs = new Map(workspace.dirs);
    const create = original === undefined || 'delete' in original;
    if (payload.type === 'file') {
      if (create) {
        if (files.has(payload.file) || dirs.has(payload.file)) {
          throw new ConflictError('another entry already uses the export path');
        }
        await requireFreeFile(workspace.root, payload.file);
      }
      files.set(payload.file, { bytes: payload.bytes, body: live.body as Body });
    } else if (payload.type === 'dir') {
      if (create && (files.has(payload.dir) || dirs.has(payload.dir))) {
        throw new ConflictError('another entry already uses the export path');
      }
      dirs.set(payload.dir, { manifest: payload.manifest, files: payload.files });
    }
    const intent: Intent = {
      version: 1,
      resource: ref,
      result: inputDigest(manifest, entries, files, dirs),
      value: live.semantic,
      ...(payload.type === 'delete' ? { absentFile: payload.file } : {})
    };
    if ((await readWorkspace(workspace.root)).digest !== workspace.digest) {
      throw new ConflictError('workspace changed during export');
    }
    await save(intentPath(folder, enrollment.id), intent);
    if ((await readWorkspace(workspace.root)).digest !== workspace.digest) {
      throw new ConflictError('workspace changed during export', repair);
    }
    if (payload.type === 'file') {
      await replaceBytes(join(workspace.root, payload.file), payload.bytes, create);
    } else if (payload.type === 'dir') {
      await writeDirExport(workspace.root, payload.dir, payload.manifest.hash, payload.files);
    }
    if (!manifest.equals(workspace.manifest)) {
      await replaceBytes(join(workspace.root, manifestName), manifest);
    }
    if (payload.type === 'delete') {
      await requireSameFile(workspace.root, payload.file, workspace.files.get(payload.file)!.bytes);
      await remove(join(workspace.root, payload.file));
    }
    await recoverLocal(folder, enrollment, await readWorkspace(workspace.root));
    printJson(
      context,
      redactData(
        {
          ...ref,
          operation: mode,
          ...(payload.type === 'delete'
            ? { deleted: true }
            : payload.type === 'dir'
              ? { dir: payload.dir }
              : { file: payload.file })
        },
        active.token
      )
    );
  });
}

async function pathExists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    (error: unknown) => {
      if (isNotFound(error)) return false;
      throw error;
    }
  );
}

/** Writes a verified tree to a hidden sibling, then swaps it into place by rename. */
async function writeDirExport(
  root: string,
  dir: string,
  hash: string,
  files: ReadonlyMap<string, Buffer>
): Promise<void> {
  const target = join(root, dir);
  await mkdir(dirname(target), { recursive: true });
  const temp = await mkdtemp(join(dirname(target), `.hactl-sync-${basename(dir)}-`));
  try {
    for (const [path, bytes] of files) {
      const file = join(temp, ...path.split('/'));
      // eslint-disable-next-line no-await-in-loop -- Sequential writes keep the tree deterministic.
      await mkdir(dirname(file), { recursive: true });
      // eslint-disable-next-line no-await-in-loop
      await writeFile(file, bytes);
    }
    const written = await localManifest(temp);
    if (written.absent || written.hash !== hash) {
      throw new HaError('the exported files did not match the remote manifest');
    }
    const trash = `${temp}-old`;
    if (await pathExists(target)) {
      await rename(target, trash);
      try {
        await rename(temp, target);
      } catch (error) {
        await rename(trash, target);
        throw error;
      }
      await rm(trash, { recursive: true, force: true });
    } else {
      await rename(temp, target);
    }
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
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
      const desired = desiredOf(workspace, entry);
      const fingerprint = semanticOf(ref, desired);
      const live = await readLive(sync.io, ref);
      const baseline = enrollment.baseline[keyOf(entry)];
      let outcome: Outcome;
      let operation: Operation | undefined;
      let blocked: string | undefined;
      let issues: Awaited<ReturnType<typeof validateKindWrite>> = [];
      if (live.state === 'unavailable') {
        outcome = 'unavailable';
        blocked = causeMessage(live.error);
      } else if (
        baseline === undefined &&
        (desired.type === 'absent' || live.state === 'present')
      ) {
        outcome = 'divergent';
        blocked =
          desired.type === 'absent'
            ? 'delete requires prior enrolled ownership'
            : 'existing config must be adopted';
      } else if (
        kindFamily(ref) !== 'editor' &&
        live.state === 'absent' &&
        baseline !== undefined
      ) {
        outcome = 'divergent';
        blocked = 'removed in Home Assistant; sync does not import deletions';
      } else {
        outcome = drift(baseline ?? null, fingerprint, live.semantic);
        if (outcome === 'local-only') {
          const candidate =
            desired.type === 'absent' ? 'delete' : live.state === 'absent' ? 'create' : 'update';
          try {
            issues = await validateKindWrite(sync.io, ref, candidate, desired);
            operation = candidate;
            blocked =
              planBlocked(ref, desired, live, active.token) ??
              (issues.length > 0 ? 'unknown references' : undefined);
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
        changes: live.state === 'unavailable' ? [] : reviewChanges(ref, live, desired, active.token)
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
    object(value) &&
    Object.entries(value).some(
      ([key, item]) => key.includes(literal) || containsLiteral(item, literal)
    )
  );
}

function checkPreimage(sync: Sync, live: unknown) {
  const token = sync.active.token.reveal();
  if (live !== null && live !== undefined && token !== '' && containsLiteral(live, token)) {
    throw new HaError(
      'stored config contains the active token; no preimage or HA write is allowed'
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
    const desired = desiredOf(workspace, entry);
    if (keyOf(item) !== keyOf(entry) || semanticOf(entry, desired) !== item.desired) {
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
      (desired.type !== 'absent' || !Object.hasOwn(sync.enrollment.baseline, keyOf(item)))
    ) {
      throw new ConflictError(
        'delete requires explicit deletion and prior enrolled ownership',
        newPlan
      );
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
      await withHa(sync, (session) => rejectYamlCollision(session, active.token, kind, op.id));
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
  const live =
    kindFamily(item) === 'dashboard'
      ? await persistDashboard(sync, item.id, body as Body, (error) => {
          rejected = { error };
        })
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
  throw rejected?.error ?? new HaError('config persistence could not be verified');
}

async function persistDashboard(
  sync: Sync,
  urlPath: string,
  body: Body,
  onDispatchError: (error: unknown) => void
) {
  try {
    await saveDashboardBody(await sync.io.session(), sync.active, urlPath, body);
  } catch (error) {
    onDispatchError(error);
  }
  return readLive(sync.io, { kind: 'dashboard', id: urlPath });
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
  if (desired.type !== 'tree') throw new ConflictError('component desired state is not a tree');
  const tree = desired;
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
  const diff = diffManifests(tree.manifest, liveTree);
  const written = [...diff.added, ...diff.changed];
  const result = await pushComponent({
    ssh: context.ssh,
    sshBytes: context.sshBytes,
    scope,
    domain: item.id,
    token,
    desired: tree.manifest,
    bytes: async () =>
      new Map(written.map((relpath) => [relpath, tree.files.get(relpath)!] as [string, Buffer])),
    live: liveTree,
    expected: async () => {
      const current = await requireLive(sync, item);
      return current.state === 'absent' ? 'absent' : current.hash;
    },
    expectedRoot: enrollment.route?.configRoot,
    mtime: Math.floor(context.now().getTime() / 1000),
    saveBackup: async (replaced) => {
      const dir = preimageDirPath(folder, journal.id, index);
      await save(join(dir, 'manifest.json'), {
        version: 1,
        context: active.context.name,
        target: scope.target,
        install: scope.install,
        domain: item.id,
        manifest: liveTree,
        createdAt: context.now().toISOString(),
        replaced: diff.changed
      });
      for (const [relpath, body] of replaced) {
        const file = join(dir, 'files', ...relpath.split('/'));
        // eslint-disable-next-line no-await-in-loop -- Private modes per file; order keeps failures simple.
        await privateDir(dirname(file));
        // eslint-disable-next-line no-await-in-loop
        await replaceBytes(file, body, true);
      }
      return undefined;
    },
    beforeDispatch: async () => {
      op.outcome = 'in-flight';
      await save(path, journal);
      onDispatch();
    },
    unverifiedHint:
      'Inspect the journal with `hactl sync journal`; the component may be partially updated.'
  });
  if (result.type === 'verified') {
    op.outcome = 'verified';
    op.restartRequired = true;
    await save(path, journal);
    await setBaseline(folder, enrollment, op, op.desired);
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
            desiredOf(workspace, workspace.entries[entryIndex]!),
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
      ...targetOutput(journal),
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
