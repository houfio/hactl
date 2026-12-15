import { commitPlan, validatePlans, planApply, previewPlan } from '../apply/apply.ts';
import type { ResourceEnv } from '../apply/types.ts';
import { ConflictError, HaError } from '../core/errors.ts';
import { withHa } from '../ha/http.ts';
import { requireSshTarget } from '../ha/ssh.ts';
import { syncKind, syncKinds, type SyncKind } from '../kinds/index.ts';
import type { WriteEnv } from '../kinds/kind.ts';
import { resolveActiveContext } from '../local/active.ts';
import { notAWorkspace, type SyncLock, readLock, writeLock, lockEntryOf } from './lock.ts';
import { planPush, type PushPlan, type Candidate, type Step } from './plan.ts';
import { itemPath, scanWorkspace, readSyncInput } from './workspace.ts';

/** `sync push`: plans one apply per workspace file or orphaned lock id and writes in order. */
export async function syncPush(
  context: ResourceEnv,
  flags: {
    readonly dryRun?: boolean;
    readonly allowUnknownRefs?: boolean;
    readonly force?: boolean;
  }
) {
  const root = context.cwd;
  const items = await scanWorkspace(root);
  const stored = await readLock(root);
  if (stored === undefined && items.length === 0) {
    throw notAWorkspace();
  }
  const lock = stored ?? {};

  const present = new Set(items.map((item) => `${item.kind}:${item.id}`));
  const ops: Candidate[] = [];
  /* eslint-disable no-await-in-loop -- File parse errors surface in scan order. */

  for (const item of items) {
    ops.push({ kind: item.kind, id: item.id, type: 'file', input: await readSyncInput(item) });
  }
  /* eslint-enable no-await-in-loop */
  for (const kind of syncKinds) {
    for (const id of Object.keys(lock[kind] ?? {})) {
      if (!present.has(`${kind}:${id}`)) {
        ops.push({ kind, id, type: 'missing' });
      }
    }
  }

  const active = await resolveActiveContext(context);
  if (ops.some((op) => syncKind(op.kind).write.usesSsh === true)) {
    requireSshTarget(active.context);
  }

  return withHa(
    context,
    async ({ session }) => {
      const env: WriteEnv = { context, active, session };
      const plan = await planPush(env, ops, lock);
      if (flags.dryRun) return previewPush(env, plan);
      const { conflicts, checks, ordered } = plan;
      if (conflicts.length > 0 && flags.force !== true) {
        throw new ConflictError(
          `changed in Home Assistant since the lock recorded them: ${conflicts
            .map(({ op }) => `${op.kind} "${op.id}"`)
            .join(', ')}`,
          'Back up local work, review `hactl sync push --dry-run`, then reconcile with `hactl sync pull` and `git diff`. A forced push (--force) can overwrite remote edits.'
        );
      }

      validatePlans(checks, flags.allowUnknownRefs);
      return executePush(env, root, lock, ordered, flags.allowUnknownRefs);
    },
    active
  );
}
export async function previewPush(env: WriteEnv, { ordered, conflicts }: PushPlan) {
  const previews = [];
  for (const step of ordered) {
    if (step.type === 'refresh' || step.type === 'unlock') continue;
    // eslint-disable-next-line no-await-in-loop -- Preserve write order and first error.
    const preview = await previewPlan(env, step.plan);
    previews.push({
      ...preview,
      ...(conflicts.includes(step) ? { conflict: true } : {}),
      ...(step.type === 'deferred' ? { pending: true } : {})
    });
  }
  return previews;
}
async function executePush(
  env: WriteEnv,
  root: string,
  lock: SyncLock,
  ordered: readonly Step[],
  allowUnknownRefs = false
) {
  const operations: { kind: SyncKind; id: string; operation: string }[] = [];
  let restartRequired = false;
  /* eslint-disable no-await-in-loop -- Writes run one at a time in dependency order, stopping at the first failure. */
  for (const step of ordered) {
    const { op } = step;
    try {
      if (step.type === 'unlock') {
        delete lock[op.kind]?.[op.id];
      } else if (step.type !== 'refresh') {
        // A pending op is re-planned now that earlier creates ran; still-absent
        // fails here like any other write.
        const ready =
          step.type === 'deferred'
            ? await planApply(env, step.plan.kind, false, op.id, step.input, {
                refSets: step.refSets
              })
            : step.plan;
        if (step.type === 'deferred') validatePlans([ready], allowUnknownRefs);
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
      } else if (step.plan.live.absent === false) {
        // A noop still records the live hash: takeovers and same edits on both sides.
        (lock[op.kind] ??= {})[op.id] = lockEntryOf(syncKind(op.kind), step.plan.live);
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
  return { operations, restartRequired };
}
