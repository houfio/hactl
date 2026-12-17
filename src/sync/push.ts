import { join } from 'node:path';
import { commitPlan, validatePlans, planApply, previewPlan } from '../apply/apply.ts';
import type { ResourceEnv } from '../apply/types.ts';
import {
  ConflictError,
  HaError,
  SshFailedError,
  TimeoutError,
  UnreachableError
} from '../core/errors.ts';
import { withHa } from '../ha/http.ts';
import { requireSshTarget } from '../ha/ssh.ts';
import { syncKind, type SyncKind } from '../kinds/index.ts';
import type { WriteEnv } from '../kinds/kind.ts';
import { resolveActiveContext } from '../local/active.ts';
import { watchPath, withWorkspace, type Workspace } from './guard.ts';
import { type SyncLock, workspaceItems, lockEntryOf, locate } from './lock.ts';
import { planPush, type PushPlan, type Candidate, type Step } from './plan.ts';
import { inspectFolder, itemPath, readSyncInput, localHash } from './workspace.ts';

/** `sync push`: plans one apply per workspace file or orphaned lock id and writes in order. */
export async function syncPush(
  context: ResourceEnv,
  flags: {
    readonly dryRun?: boolean;
    readonly allowUnknownRefs?: boolean;
    readonly force?: boolean;
  }
) {
  return withWorkspace(context.cwd, { readOnly: flags.dryRun === true }, async (workspace) => {
    const { root, stored } = workspace;
    const items = await workspaceItems(root, stored);
    const lock = stored ?? {};
    const ops: Candidate[] = [];
    const snapshots = new Map<Candidate, () => Promise<void>>();
    /* eslint-disable no-await-in-loop -- Parse files in scan order and capture inputs before contacting HA. */
    for (const { kind, id, path } of items) {
      const check = await watchPath(join(root, itemPath(kind, id)), path !== undefined);
      const op: Candidate =
        path === undefined
          ? { kind, id, type: 'missing' }
          : { kind, id, type: 'file', input: await readSyncInput({ kind, id, path }) };
      ops.push(op);
      snapshots.set(op, check);
    }
    /* eslint-enable no-await-in-loop */
    async function checkLocal(op: Candidate) {
      await workspace.check();
      await inspectFolder(root, syncKind(op.kind));
      const check = snapshots.get(op);
      if (!check) throw new Error('Missing workspace snapshot');
      await check();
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
        return executePush(env, workspace, lock, ordered, checkLocal, flags.allowUnknownRefs);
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
async function previewPush(env: WriteEnv, { ordered, conflicts }: PushPlan) {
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
            ? await planApply(env, step.plan.kind, false, op.id, step.input, {
                hasReference: step.hasReference
              })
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
