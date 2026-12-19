import { join } from 'node:path';
import { commitPlan, validatePlans, planApply, previewPlan } from '../apply/apply.ts';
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
import { configScope } from '../ha/ssh.ts';
import { syncKind, type SyncKind } from '../kinds/index.ts';
import type { WriteEnv } from '../kinds/kind.ts';
import { resolveActiveContext } from '../local/active.ts';
import { addImpact } from '../operations/impact.ts';
import { candidates, type Target } from './candidates.ts';
import { withWorkspace, type Workspace } from './guard.ts';
import { type SyncLock, lockEntryOf, locate } from './lock.ts';
import { planPush, type PushPlan, type Candidate, type Step } from './plan.ts';
import { itemPath, localHash } from './workspace.ts';

/** `sync push`: plans one apply per workspace file or orphaned lock id and writes in order. */
export async function syncPush(
  context: ResourceEnv,
  flags: {
    readonly dryRun?: boolean;
    readonly references?: boolean;
    readonly allowUnknownRefs?: boolean;
    readonly force?: boolean;
  },
  target?: Target
) {
  return withWorkspace(context.cwd, { readOnly: flags.dryRun === true }, async (workspace) => {
    const { root, stored } = workspace;
    const { ops, checkLocal } = await candidates(workspace, target);
    const lock = stored ?? {};
    const active = await resolveActiveContext(context, flags.dryRun === true ? 'read' : 'write');
    if (ops.some((op) => syncKind(op.kind).write.usesSsh === true)) {
      configScope(active.context);
    }

    return withHa(
      context,
      async ({ session, read }) => {
        const env: WriteEnv = { context, active, session, read };
        const plan = await planPush(env, ops, lock);
        if (flags.dryRun) {
          const preview = await previewPush(env, plan, flags.references);
          // The plan can outlive a local edit while HA validates its blocks.
          // eslint-disable-next-line no-await-in-loop -- Bound concurrent tree reads.
          for (const op of ops) await checkLocal(op);
          return preview;
        }
        const { conflicts, checks, ordered } = plan;
        if (conflicts.length > 0 && flags.force !== true) {
          const reasons = await Promise.all(
            conflicts.map(async ({ op, plan: item }) => {
              const { kind, id } = op;
              const base = lock[kind]?.[id];
              const label = `${kind} "${id}"`;
              if (!base) return `${label} (untracked live ID: takeover)`;
              if (item?.live.absent) return `${label} (deleted in Home Assistant)`;
              const unchanged =
                op.type === 'file' &&
                (await localHash({ kind, id, path: join(root, itemPath(kind, id)) })) === base.hash;
              return `${label} (${unchanged ? 'remote edit' : 'divergent changes'})`;
            })
          );
          throw new ConflictError(
            `push blocked: ${reasons.join(', ')}`,
            'Back up local work. Inspect `hactl sync status` and `hactl sync push --dry-run`. Reconcile with `hactl sync pull` and `git diff`. --force accepts conflicts across the entire batch.'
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
async function previewPush(env: WriteEnv, { ordered, conflicts }: PushPlan, references = false) {
  const rows = [];
  for (const step of ordered) {
    if (step.type === 'unlock') continue;
    if (
      step.type === 'refresh' &&
      !step.waiting &&
      !step.plan.issues.length &&
      !step.plan.errors?.length
    )
      continue;
    // eslint-disable-next-line no-await-in-loop -- Preserve write order and first error.
    const preview = await previewPlan(env, step.plan);
    rows.push({
      plan: step.plan,
      file: itemPath(step.op.kind, step.op.id),
      preview: {
        ...preview,
        ...(step.type !== 'deferred' && step.waiting
          ? {
              deferred: step.waiting.map((ref) => ({
                ...referenceLocation(ref),
                reason: 'entity_registration'
              }))
            }
          : {}),
        ...(conflicts.includes(step) ? { conflict: true } : {}),
        ...(step.type === 'deferred' ? { pending: true } : {})
      }
    });
  }
  if (references) await addImpact(env, rows);
  return rows.map((row) => row.preview);
}
async function executePush(
  env: WriteEnv,
  workspace: Workspace,
  lock: SyncLock,
  ordered: readonly Step[],
  checkLocal: (op: Candidate) => Promise<void>,
  allowUnknownRefs = false
) {
  const operations: { kind: SyncKind; id: string; operation: string }[] = [];
  let restartRequired = false;
  /* eslint-disable no-await-in-loop -- Writes run one at a time in dependency order, stopping at the first failure. */
  for (const step of ordered) {
    const { op } = step;
    let writing = false;
    try {
      if (step.type !== 'unlock' && step.type !== 'deferred' && step.waiting) {
        const issues = await unknownRefs(step.waiting, liveReferences(env.session, env.read));
        validatePlans([{ ...step.plan, issues }], allowUnknownRefs);
      }
      if (step.type === 'refresh' && !step.plan.live.absent) {
        const old = lock[op.kind]?.[op.id];
        const next = lockEntryOf(syncKind(op.kind), step.plan.live);
        if (old?.hash === next.hash && old.id === next.id) continue;
      }
      if (step.type !== 'deferred') await recheckLive(env, step, lock);
      await checkLocal(op);
      if (step.type === 'unlock') {
        delete lock[op.kind]?.[op.id];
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
        } else {
          writing = true;
          const { id: writtenId, back, extras } = await commitPlan(env, ready);
          writing = false;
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
        error.message = `sync push failed at ${op.kind} "${op.id}" after ${operations.length} completed operation(s): ${error.message}`;
      }
      throw error;
    }
  }
  /* eslint-enable no-await-in-loop */
  return { operations, restartRequired };
}
