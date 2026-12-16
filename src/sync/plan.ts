import { planApply, type ApplyPlan } from '../apply/apply.ts';
import { liveReferences, type ReferenceSets } from '../apply/refs.ts';
import type { LiveRead } from '../apply/types.ts';
import { ConfigError, ConflictError, NotFoundError } from '../core/errors.ts';
import { syncKind, syncWriteOrder, type SyncKind } from '../kinds/index.ts';
import type { WriteEnv } from '../kinds/kind.ts';
import { type SyncLock, lockHashOf, locate } from './lock.ts';
import { itemPath } from './workspace.ts';

type Target = { kind: SyncKind; id: string };
export type Candidate = Target & ({ type: 'file'; input: unknown } | { type: 'missing' });
export type Step =
  | { type: 'unlock'; op: Candidate; plan: undefined }
  | { type: 'refresh' | 'write' | 'delete'; op: Candidate; plan: ApplyPlan }
  | {
      type: 'deferred';
      op: Candidate;
      plan: ApplyPlan;
      input: unknown;
      refSets: ReferenceSets | undefined;
    };
export async function planPush(env: WriteEnv, ops: readonly Candidate[], lock: SyncLock) {
  // Remove ops resolve first: `keep` kinds fail, and the reference sets below
  // subtract only what still-live items provide.
  const liveOf = new Map<Candidate, LiveRead>();
  const gone = new Set<Candidate>();
  /* eslint-disable no-await-in-loop -- Live reads run in scan order; the first failure stops the push. */
  for (const op of ops) {
    if (op.type === 'file') {
      continue;
    }
    const target = syncKind(op.kind);
    const at = await locate(env, target, op.id, lock[op.kind]?.[op.id]?.id);
    if (at.id !== op.id)
      throw new ConflictError(
        `${op.kind} "${op.id}" was renamed to "${at.id}" in Home Assistant`,
        'Run `hactl sync pull` to move its file and lock entry.'
      );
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
  }
  /* eslint-enable no-await-in-loop */

  // References count what the same push creates as known and deletes as unknown.
  let refSets: ReferenceSets | undefined;
  if (ops.some((op) => op.type === 'file')) {
    const live = await liveReferences(env.session);
    const merged: Record<string, Set<string>> = Object.fromEntries(
      Object.entries(live).map(([name, ids]) => [name, new Set(ids)])
    );
    for (const op of ops) {
      for (const ref of syncKind(op.kind).sync.provides?.(op.id) ?? []) {
        if (op.type === 'file') {
          (merged[ref.kind] ??= new Set()).add(ref.id);
        } else if (!gone.has(op)) {
          merged[ref.kind]?.delete(ref.id);
        }
      }
    }
    refSets = merged;
  }

  /* eslint-disable no-await-in-loop -- Preflight reads run in scan order. */
  const deferred: { op: Extract<Candidate, { type: 'file' }>; live: LiveRead }[] = [];
  const planned: Step[] = [];
  for (const op of ops) {
    const target = syncKind(op.kind);
    const locked = lock[op.kind]?.[op.id];
    if (op.type === 'missing') {
      if (gone.has(op)) {
        planned.push({ type: 'unlock', op, plan: undefined });
      } else {
        planned.push({
          type: 'delete',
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
    const plan = await planApply(env, target, false, op.id, op.input, { refSets, live: at.live });
    planned.push({ type: plan.operation === 'noop' ? 'refresh' : 'write', op, plan });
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
        type: 'deferred',
        op,
        input: op.input,
        refSets,
        plan: await planApply(env, syncKind(op.kind), false, op.id, op.input, {
          refSets,
          live,
          pending: true
        })
      });
    }
  }
  /* eslint-enable no-await-in-loop */

  const rank = (kind: SyncKind) => syncWriteOrder.indexOf(kind);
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
