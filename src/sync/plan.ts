import { planApply, type ApplyPlan } from '../apply/apply.ts';
import { liveReferences, unknownRefs } from '../apply/refs.ts';
import type { Reference } from '../apply/store.ts';
import type { LiveRead } from '../apply/types.ts';
import {
  ConfigError,
  ConflictError,
  NotFoundError,
  UsageError,
  type HactlError
} from '../core/errors.ts';
import type { HaReader } from '../ha/http.ts';
import { referenceRules, syncKind, syncWriteOrder } from '../kinds/index.ts';
import type { Identity, WriteEnv } from '../kinds/kind.ts';
import { ahead, itemReader, type ItemReader } from './ahead.ts';
import { type SyncLock, lockHashOf, locate } from './lock.ts';
import { itemPath, type Target } from './workspace.ts';

export type Candidate = Target & ({ type: 'file'; input: unknown } | { type: 'missing' });
export type Step =
  | { type: 'unlock'; op: Candidate; plan: undefined }
  | { type: 'refresh' | 'write' | 'delete'; op: Candidate; plan: ApplyPlan; waiting?: Reference[] }
  | {
      type: 'deferred';
      op: Candidate;
      plan: ApplyPlan;
      input: unknown;
    };
const key = ({ kind, id }: Identity) => `${kind}:${id}`;
async function providedKeys(op: Target, read: HaReader) {
  const refs = await syncKind(op.kind).sync.provides?.(op.id, read);
  return refs?.map(key) ?? [];
}

function mayRegister(op: Target, target: Identity) {
  return syncKind(op.kind).sync.mayRegister?.(op.id, target) ?? false;
}

function rank({ op }: Step) {
  const position = syncWriteOrder.indexOf(op.kind);
  return op.type === 'file' ? position : 2 * syncWriteOrder.length - position;
}

export async function resolveReferences(
  env: WriteEnv,
  steps: readonly Step[],
  workspaceIssues?: readonly Target[]
) {
  const packages = new Set<string>();
  const refs = steps.flatMap((step) => {
    const { op, plan } = step;
    const source = workspaceIssues && syncKind(op.kind).sourceDocuments;
    let items = plan?.desired?.refs ?? [];
    if (source && op.type === 'file' && typeof op.input === 'string') {
      const { body } = source.inspect(Buffer.from(op.input));
      for (const provider of source.potentialProviders(body)) packages.add(key(provider));
      items = source.references(body, referenceRules);
    }
    return items.map((ref) => Object.assign({ step }, ref));
  });
  if (!refs.length) return [];
  const live = liveReferences(env.session, env.read);
  const targets = new Map<string, 'confirmed' | 'removed' | 'invalid_provider'>();
  for (const { op, plan } of steps) {
    if (!plan || !plan.kind.sync?.provides) continue;
    // eslint-disable-next-line no-await-in-loop -- Reuse the shared registry read.
    for (const id of await providedKeys(op, env.read))
      if (targets.get(id) !== 'removed')
        targets.set(id, plan.operation === 'delete' ? 'removed' : 'confirmed');
  }
  for (const item of workspaceIssues ?? []) {
    // eslint-disable-next-line no-await-in-loop -- Reuse the same registry snapshot.
    for (const id of await providedKeys(item, env.read))
      if (targets.get(id) !== 'removed') targets.set(id, 'invalid_provider');
  }
  const missing = await unknownRefs(refs, async (kind, id) => {
    const status = targets.get(`${kind}:${id}`);
    return status ? status === 'confirmed' : live(kind, id);
  });
  const waits = new Set(
    missing
      .filter((ref) => !targets.has(key(ref)) && mayRegister(ref.step.op, ref))
      .map((ref) => ref.step)
  );
  // Mutually waiting peers cannot bootstrap each other by filename order.
  const providers = steps.filter(
    (step) =>
      step.plan?.operation === 'create' && step.plan.kind.sync?.mayRegister && !waits.has(step)
  );
  return missing.map(({ step, ...ref }) => {
    const status = targets.get(key(ref));
    if (status === 'removed' || status === 'invalid_provider') return { step, ref, status };
    if (providers.some((provider) => rank(provider) <= rank(step) && mayRegister(provider.op, ref)))
      return { step, ref, status: 'entity_registration' as const };
    const reason = workspaceIssues?.some((item) => mayRegister(item, ref))
      ? 'invalid_provider'
      : packages.has(key(ref))
        ? 'package_activation'
        : 'missing';
    return { step, ref, status: reason } as const;
  });
}

async function current(env: WriteEnv, op: Candidate, lock: SyncLock, read: ItemReader) {
  const at = await locate(env, syncKind(op.kind), op.id, lock[op.kind]?.[op.id]?.id, read);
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
  const readItem = itemReader(env, ops);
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
      const at = await current(env, op, lock, readItem);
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

  type FileOp = Extract<Candidate, { type: 'file' }>;
  async function planOp(
    op: Candidate
  ): Promise<Step | { type: 'pending'; op: FileOp; live: LiveRead } | undefined> {
    const target = syncKind(op.kind);
    if (op.type === 'missing') {
      if (gone.has(op)) return { type: 'unlock', op, plan: undefined };
      const live = liveOf.get(op);
      return (
        live && {
          type: 'delete',
          op,
          plan: await planApply(env, target, true, op.id, undefined, { live })
        }
      );
    }
    const { live } = await current(env, op, lock, readItem);
    if (live.absent && !target.write.canCreate) {
      if (lock[op.kind]?.[op.id] !== undefined) {
        throw new ConflictError(
          `${op.kind} "${op.id}" no longer exists in Home Assistant`,
          'Restore it there, or run `hactl sync pull` to drop its file and lock entry.'
        );
      }
      if (target.sync.awaitsEntities === true) return { type: 'pending', op, live };
    }
    const plan = await planApply(env, target, false, op.id, op.input, {
      deferReferences: true,
      live
    });
    return { type: plan.operation === 'noop' ? 'refresh' : 'write', op, plan };
  }

  /* eslint-disable no-await-in-loop -- Take plans in scan order, so the first failure is always the same. */
  const deferred: { op: FileOp; live: LiveRead }[] = [];
  const planned: Step[] = [];
  const planAhead = ahead(ops, planOp);
  for (const op of ops) {
    try {
      const step = await planAhead(op);
      if (step?.type === 'pending') deferred.push(step);
      else if (step) planned.push(step);
    } catch (error) {
      reject(op, error);
    }
  }
  if (deferred.length > 0) {
    const creates = planned.some(
      ({ plan }) => plan?.operation === 'create' && plan.kind.sync?.mayRegister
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
  /* eslint-enable no-await-in-loop */

  const waitsOnPeer = new Set<Step>();
  if (!report) {
    const findings = await resolveReferences(env, planned);
    for (const [step, rows] of Map.groupBy(findings, (row) => row.step)) {
      if (!step.plan) continue;
      const issues: Reference[] = [];
      for (const { ref, status } of rows) {
        if (step.type !== 'deferred' && status === 'entity_registration') {
          (step.waiting ??= []).push(ref);
          if (mayRegister(step.op, ref)) waitsOnPeer.add(step);
        } else issues.push(ref);
      }
      step.plan = { ...step.plan, issues };
    }
  }
  const ordered = planned.toSorted(
    (a, b) => rank(a) - rank(b) || Number(waitsOnPeer.has(a)) - Number(waitsOnPeer.has(b))
  );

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
