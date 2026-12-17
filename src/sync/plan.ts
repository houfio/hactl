import { planApply, type ApplyPlan } from '../apply/apply.ts';
import { liveReferences, unknownRefs, type ReferenceLookup } from '../apply/refs.ts';
import type { LiveRead } from '../apply/types.ts';
import {
  ConfigError,
  ConflictError,
  NotFoundError,
  UsageError,
  type HactlError
} from '../core/errors.ts';
import type { HaReader } from '../ha/http.ts';
import { syncKind, syncWriteOrder } from '../kinds/index.ts';
import type { WriteEnv } from '../kinds/kind.ts';
import type { Target } from './candidates.ts';
import { type SyncLock, lockHashOf, locate } from './lock.ts';
import { itemPath } from './workspace.ts';

export type Candidate = Target & ({ type: 'file'; input: unknown } | { type: 'missing' });
export type Step =
  | { type: 'unlock'; op: Candidate; plan: undefined }
  | { type: 'refresh' | 'write' | 'delete'; op: Candidate; plan: ApplyPlan }
  | {
      type: 'deferred';
      op: Candidate;
      plan: ApplyPlan;
      input: unknown;
    };
export async function providedKeys(op: Target, read: HaReader, allowPrediction: boolean) {
  const refs = await syncKind(op.kind).sync.provides?.(op.id, read, allowPrediction);
  return refs?.map((ref) => `${ref.kind}:${ref.id}`) ?? [];
}

export function plannedReferences(env: WriteEnv, steps: readonly Step[]): ReferenceLookup {
  const { read } = env;
  const hasLive = liveReferences(env.session, read);
  async function inventory() {
    const entries = await Promise.all(
      steps.map(async ({ op, plan }) => {
        if (!plan) return [];
        const keys = await providedKeys(op, read, plan.operation === 'create');
        return keys.map((key) => [key, plan.operation !== 'delete'] as const);
      })
    );
    return new Map(entries.flat());
  }
  let pending: ReturnType<typeof inventory> | undefined;
  return async (kind, id) => {
    pending ??= inventory();
    return (await pending).get(`${kind}:${id}`) ?? hasLive(kind, id);
  };
}

async function current(env: WriteEnv, op: Candidate, lock: SyncLock) {
  const at = await locate(env, syncKind(op.kind), op.id, lock[op.kind]?.[op.id]?.id);
  if (at.id !== op.id)
    throw new ConflictError(
      `${op.kind} "${op.id}" was renamed to "${at.id}" in Home Assistant`,
      'Run `hactl sync pull` to move its file and lock entry.'
    );
  return at;
}

export async function planPush(
  env: WriteEnv,
  ops: readonly Candidate[],
  lock: SyncLock,
  report?: (op: Candidate, error: HactlError) => void
) {
  function reject(op: Candidate, error: unknown) {
    if (
      !report ||
      !(
        error instanceof ConfigError ||
        error instanceof ConflictError ||
        error instanceof NotFoundError ||
        error instanceof UsageError
      )
    )
      throw error;
    report(op, error);
  }
  // Remove ops resolve first: `keep` kinds fail, and the reference sets below
  // subtract only what still-live items provide.
  const liveOf = new Map<Candidate, LiveRead>();
  const gone = new Set<Candidate>();
  /* eslint-disable no-await-in-loop -- Live reads run in scan order; the first failure stops the push. */
  for (const op of ops) {
    if (op.type === 'file') {
      continue;
    }
    try {
      const target = syncKind(op.kind);
      const at = await current(env, op, lock);
      if (at.live.absent) {
        gone.add(op);
        continue;
      }
      if (target.sync.keep === true) {
        throw new ConfigError(
          `${op.kind} "${at.id}" is locked but "${itemPath(op.kind, op.id)}" is missing: sync never deletes it`,
          `Restore the file, or remove "${op.id}" from the ${op.kind} lock entries using hactl sync forget ${op.kind}${target.singleton ? '' : ` ${op.id}`}.`
        );
      }
      liveOf.set(op, at.live);
    } catch (error) {
      reject(op, error);
    }
  }
  /* eslint-enable no-await-in-loop */

  /* eslint-disable no-await-in-loop -- Preflight reads run in scan order. */
  const deferred: { op: Extract<Candidate, { type: 'file' }>; live: LiveRead }[] = [];
  const planned: Step[] = [];
  for (const op of ops) {
    try {
      const target = syncKind(op.kind);
      const locked = lock[op.kind]?.[op.id];
      if (op.type === 'missing') {
        if (gone.has(op)) {
          planned.push({ type: 'unlock', op, plan: undefined });
        } else if (liveOf.has(op)) {
          planned.push({
            type: 'delete',
            op,
            plan: await planApply(env, target, true, op.id, undefined, { live: liveOf.get(op) })
          });
        }
        continue;
      }
      const at = await current(env, op, lock);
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
      const plan = await planApply(env, target, false, op.id, op.input, {
        deferReferences: true,
        live: at.live
      });
      planned.push({ type: plan.operation === 'noop' ? 'refresh' : 'write', op, plan });
    } catch (error) {
      reject(op, error);
    }
  }
  if (deferred.length > 0) {
    const creates = planned.some(
      ({ op, plan }) =>
        plan?.operation === 'create' && syncKind(op.kind).sync.createsEntities === true
    );
    for (const { op, live } of deferred) {
      try {
        if (!creates) throw new NotFoundError(`${op.kind} "${op.id}" does not exist`);
        planned.push({
          type: 'deferred',
          op,
          input: op.input,
          plan: await planApply(env, syncKind(op.kind), false, op.id, op.input, {
            deferReferences: true,
            live,
            pending: true
          })
        });
      } catch (error) {
        reject(op, error);
      }
    }
  }
  // A consumer can precede its provider. Resolve only once all operations are known.
  if (!report) {
    const has = plannedReferences(env, planned);
    for (const step of planned) {
      const refs = step.plan?.desired?.refs;
      if (step.plan && refs?.length)
        step.plan = { ...step.plan, issues: await unknownRefs(refs, has) };
    }
  }
  /* eslint-enable no-await-in-loop */

  const rank = (kind: Target['kind']) => syncWriteOrder.indexOf(kind);
  const ordered = [
    ...planned
      .filter((entry) => entry.type !== 'delete' && entry.type !== 'unlock')
      .sort((a, b) => rank(a.op.kind) - rank(b.op.kind)),
    ...planned
      .filter((entry) => entry.type === 'delete' || entry.type === 'unlock')
      .sort((a, b) => rank(b.op.kind) - rank(a.op.kind))
  ];

  // Only a matching file can silently adopt an existing live ID.
  const conflicts = ordered.filter(({ op, plan }) => {
    if (!plan || plan.operation === 'noop') return false;
    const locked = lock[op.kind]?.[op.id];
    if (!locked) return !plan.live.absent;
    return plan.live.absent || lockHashOf(syncKind(op.kind), plan.live) !== locked.hash;
  });
  return { ordered, conflicts, checks: planned.flatMap((step) => (step.plan ? [step.plan] : [])) };
}
export type PushPlan = Awaited<ReturnType<typeof planPush>>;
