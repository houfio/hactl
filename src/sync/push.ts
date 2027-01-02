import {
  commitPlan,
  validatePlans,
  planApply,
  previewPlan,
  type ApplyPlan
} from '../apply/apply.ts';
import { liveReferences, referenceLocation, unknownRefs } from '../apply/refs.ts';
import type { ResourceEnv } from '../apply/types.ts';
import {
  ConflictError,
  HaError,
  SshFailedError,
  TimeoutError,
  UnreachableError
} from '../core/errors.ts';
import { freshReader, withHa } from '../ha/http.ts';
import { syncKind } from '../kinds/index.ts';
import type { WriteEnv } from '../kinds/kind.ts';
import { addImpact } from '../operations/impact.ts';
import { candidates } from './candidates.ts';
import type { Row } from './changes.ts';
import { workspaceContext } from './context.ts';
import { withWorkspace, type Workspace } from './guard.ts';
import { type SyncLock, type LockEntry, lockEntryOf, locate } from './lock.ts';
import { planPush, type PushPlan, type Candidate, type Step, type Warning } from './plan.ts';
import type { Selection } from './selection.ts';
import { itemPath } from './workspace.ts';

type PushRow = Row<ApplyPlan['operation'] | 'lock' | 'skip'> & {
  restartRequired?: true;
  warnings?: readonly Warning[];
};

/** `sync push`: plans one apply per workspace file or orphaned lock id and writes in order. */
export async function syncPush(
  context: ResourceEnv,
  flags: {
    readonly dryRun?: boolean;
    readonly references?: boolean;
    readonly allowUnknownRefs?: boolean;
    readonly force?: boolean;
  },
  selection: Selection = {}
) {
  return withWorkspace(context.cwd, { readOnly: flags.dryRun === true }, async (workspace) => {
    const { ops, checkLocal } = await candidates(workspace, selection);
    if (!ops.length) return [];
    const lock = workspace.stored ?? {};
    const active = await workspaceContext(
      context,
      workspace,
      flags.dryRun === true ? 'read' : 'write',
      ops.some((op) => syncKind(op.kind).write.usesSsh === true) ? 'both' : 'api'
    );

    return withHa(
      context,
      async ({ session, read }) => {
        const env: WriteEnv = { context, active, session, read };
        const plan = await planPush(env, ops, lock, { force: flags.force });
        if (flags.dryRun) {
          const preview = await previewPush(env, plan, lock, flags);
          // The plan can outlive a local edit while HA validates its blocks.
          // eslint-disable-next-line no-await-in-loop -- Bound concurrent tree reads.
          for (const op of ops) await checkLocal(op);
          return preview;
        }
        const { conflicts, checks, ordered } = plan;
        if (conflicts.length > 0 && flags.force !== true) {
          const reasons = conflicts.map(({ op, changes: { local, remote } }) =>
            remote === 'added'
              ? `${op.kind} "${op.id}" (exists in Home Assistant but is not tracked)`
              : `${op.kind} "${op.id}" (${local} here, ${remote} in Home Assistant)`
          );
          throw new ConflictError(
            `push blocked: ${reasons.join(', ')}`,
            'Compare with `hactl sync push --dry-run`. Then decide per item: take the version in HA with `hactl sync pull <kind> <id> --force`, or send yours with `hactl sync push <kind> <id> --force`. Each discards the other version.'
          );
        }

        validatePlans(checks, flags.allowUnknownRefs);
        return executePush(
          { ...env, read: freshReader(session) },
          workspace,
          lock,
          ordered,
          checkLocal,
          flags.allowUnknownRefs
        );
      },
      active
    );
  });
}

async function recheckLive(env: WriteEnv, step: Step, lock: SyncLock) {
  const { kind, id } = step.op;
  const target = syncKind(kind);
  const planned = step.plan?.live;
  const stable =
    planned && !planned.absent ? target.sync.tracking?.stableId(planned) : lock[kind]?.[id]?.id;
  const current = await locate(env, target, id, stable);
  const live = current.live;
  const matches =
    !planned || planned.absent
      ? live.absent
      : !live.absent &&
        live.hash === planned.hash &&
        live.readOnly === planned.readOnly &&
        target.sync.tracking?.stableId(live) === stable;
  if (current.id !== id || !matches)
    throw new ConflictError(
      `${kind} "${id}" changed in Home Assistant after planning`,
      'Review hactl sync status and preview again. --force cannot bypass a stale plan.'
    );
}

/** The entry an unchanged item should have, or undefined when it already does. */
function staleEntry({ op, plan }: Step, lock: SyncLock): LockEntry | undefined {
  if (!plan || plan.live.absent) return;
  const old = lock[op.kind]?.[op.id];
  const next = lockEntryOf(syncKind(op.kind), plan.live);
  return old?.hash === next.hash && old.id === next.id ? undefined : next;
}

async function previewPush(
  env: WriteEnv,
  { ordered, conflicts }: PushPlan,
  lock: SyncLock,
  { references = false, force = false }
) {
  const rows = [];
  const planned = [];
  for (const step of ordered) {
    const { op, changes, plan } = step;
    const { kind, id } = op;
    if (step.type === 'skip') {
      const issues = step.issues.map(referenceLocation);
      rows.push({ kind, id, operation: 'skip', ...changes, ...(issues.length && { issues }) });
      continue;
    }
    if (!plan) {
      rows.push({ kind, id, operation: 'lock', ...changes });
      continue;
    }
    const waiting = step.type === 'deferred' ? undefined : step.waiting;
    const stale = step.type === 'refresh' && staleEntry(step, lock) !== undefined;
    const warnings = step.type === 'refresh' ? step.warnings : [];
    if (step.type === 'refresh' && !stale && !waiting && !plan.issues.length && !warnings.length)
      continue;
    // eslint-disable-next-line no-await-in-loop -- Preserve write order and first error.
    const details = await previewPlan(env, plan);
    const preview = {
      ...details,
      operation: stale ? 'lock' : details.operation,
      ...changes,
      ...(waiting && {
        deferred: waiting.map((ref) =>
          Object.assign(referenceLocation(ref), { reason: 'entity_registration' })
        )
      }),
      ...(warnings.length && { warnings }),
      ...(!force && conflicts.includes(step) && { conflict: true }),
      ...(step.type === 'deferred' && { pending: true })
    };
    rows.push(preview);
    planned.push({ plan, file: itemPath(kind, id), preview });
  }
  if (references) await addImpact(env, planned);
  return rows;
}

async function executePush(
  env: WriteEnv,
  workspace: Workspace,
  lock: SyncLock,
  ordered: readonly Step[],
  checkLocal: (op: Candidate) => Promise<void>,
  allowUnknownRefs = false
) {
  const rows: PushRow[] = [];
  let written = 0;
  /* eslint-disable no-await-in-loop -- Writes run one at a time in dependency order, stopping at the first failure. */
  for (const step of ordered) {
    const { op, changes } = step;
    const row = (operation: PushRow['operation']): PushRow => ({
      kind: op.kind,
      id: op.id,
      operation,
      ...changes
    });
    if (step.type === 'skip') {
      rows.push(row('skip'));
      continue;
    }
    let writing = false;
    try {
      const missing =
        'waiting' in step && step.waiting
          ? await unknownRefs(step.waiting, liveReferences(env.session, env.read))
          : [];
      const warnings =
        step.type === 'refresh' ? [...step.warnings, ...missing.map(referenceLocation)] : [];
      if (step.type === 'write')
        validatePlans([{ ...step.plan, issues: missing }], allowUnknownRefs);
      const stale = step.type === 'refresh' ? staleEntry(step, lock) : undefined;
      if (step.type === 'refresh' && !stale) {
        if (warnings.length) rows.push({ ...row('noop'), warnings });
        continue;
      }
      if (step.type !== 'deferred') await recheckLive(env, step, lock);
      await checkLocal(op);
      if (step.type === 'unlock') {
        delete lock[op.kind]?.[op.id];
        rows.push(row('lock'));
      } else if (step.type !== 'refresh') {
        // A pending op is re-planned now that earlier creates ran; still-absent
        // fails here like any other write.
        const ready =
          step.type === 'deferred'
            ? await planApply(env, step.plan.kind, false, op.id, step.input)
            : step.plan;
        if (step.type === 'deferred') {
          validatePlans([ready], allowUnknownRefs);
          await checkLocal(op);
        }
        if (ready.operation === 'noop') {
          if (ready.live.absent === false) {
            (lock[op.kind] ??= {})[op.id] = lockEntryOf(syncKind(op.kind), ready.live);
          }
          rows.push(row('lock'));
        } else {
          writing = true;
          const { id: writtenId, back, extras } = await commitPlan(env, ready);
          writing = false;
          if (ready.operation === 'create' && writtenId !== op.id) {
            throw new HaError(
              `${op.kind} "${op.id}" was created as "${writtenId}": Home Assistant assigns its own ids`,
              `Rename "${itemPath(op.kind, op.id)}" to "${itemPath(op.kind, writtenId)}" and update references to "${op.id}", then push again.`
            );
          }
          written++;
          rows.push({
            ...row(ready.operation),
            ...(extras['restartRequired'] === true && { restartRequired: true })
          });
          if (ready.operation === 'delete') {
            delete lock[op.kind]?.[op.id];
          } else if (back !== undefined) {
            (lock[op.kind] ??= {})[writtenId] = lockEntryOf(syncKind(op.kind), back);
          }
        }
      } else if (stale) {
        // Nothing to write, but the lock has to learn about equal content on both sides.
        (lock[op.kind] ??= {})[op.id] = stale;
        rows.push({ ...row('lock'), ...(warnings.length && { warnings }) });
      }
      await checkLocal(op);
      await workspace.save(lock);
    } catch (error) {
      if (error instanceof Error) {
        if (
          writing &&
          (error instanceof UnreachableError ||
            error instanceof TimeoutError ||
            error instanceof SshFailedError)
        ) {
          error.message +=
            '; write outcome uncertain. Inspect Home Assistant, hactl sync status and hactl sync push --dry-run before retrying.';
        }
        error.message = `sync push failed at ${op.kind} "${op.id}" after ${written} completed operation(s): ${error.message}`;
      }
      throw error;
    }
  }
  /* eslint-enable no-await-in-loop */
  return rows;
}
