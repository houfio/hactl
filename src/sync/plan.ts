import { planApply, type ApplyPlan, type Checked } from '../apply/apply.ts';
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
import { changesOf, isConflict, renamed, type Changes } from './changes.ts';
import { type SyncLock, liveHashOf, locate } from './lock.ts';
import { itemPath, type Target } from './workspace.ts';

export type Candidate = Target &
  ({ type: 'file'; input: unknown; hash: () => Promise<string> } | { type: 'missing' });
interface SkipStep {
  type: 'skip';
  op: Candidate;
  plan: undefined;
  changes: Changes;
  /** What the item that stays in HA uses, and which of it this push would delete. */
  refs: readonly Reference[];
  issues: Reference[];
}
export type Step = { changes: Changes } & (
  | SkipStep
  | { type: 'unlock'; op: Candidate; plan: undefined }
  | { type: 'refresh' | 'write' | 'delete'; op: Candidate; plan: ApplyPlan; waiting?: Reference[] }
  | {
      type: 'deferred';
      op: Candidate;
      plan: ApplyPlan;
      input: unknown;
    }
);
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
  const all = steps.flatMap((step) => {
    const { op, plan } = step;
    const source = workspaceIssues && syncKind(op.kind).sourceDocuments;
    let items = step.type === 'skip' ? step.refs : (plan?.desired?.refs ?? []);
    if (source && op.type === 'file' && typeof op.input === 'string') {
      const { body } = source.inspect(Buffer.from(op.input));
      for (const provider of source.potentialProviders(body)) packages.add(key(provider));
      items = source.references(body, referenceRules);
    }
    return items.map((ref) => Object.assign({ step }, ref));
  });
  if (!all.length) return [];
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
  // An item that push leaves alone only matters for what push takes away from it.
  const refs = all.filter((ref) => ref.step.type !== 'skip' || targets.get(key(ref)) === 'removed');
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

interface PushOptions {
  /** Also send files whose item changed only in HA. */
  readonly force?: boolean | undefined;
  /** Collects problems of single items instead of stopping at the first. */
  readonly report?: ((op: Candidate, error: HactlError) => void) | undefined;
}

const fileHash = async (op: Candidate) => (op.type === 'file' ? op.hash() : undefined);

/** The step for an item whose file did not change while HA did, or undefined. */
async function skipped(
  env: WriteEnv,
  op: Candidate,
  lock: SyncLock,
  read: ItemReader,
  force: boolean
) {
  const target = syncKind(op.kind);
  const base = lock[op.kind]?.[op.id];
  if (!base || op.type === 'missing') return;
  const at = await locate(env, target, op.id, base.id, read);
  const moved = at.id !== op.id;
  const live = liveHashOf(target, at.live);
  if ((!moved && (force || live === base.hash)) || (await op.hash()) !== base.hash) return;
  const step: SkipStep = {
    type: 'skip',
    op,
    plan: undefined,
    changes: moved ? renamed(base.hash, base.hash, at.id) : changesOf(base.hash, live, base.hash),
    refs: [],
    issues: []
  };
  if (!at.live.absent && !at.live.readOnly && target.write.input.type === 'file') {
    const kept = await target.write.prepare(at.id, at.live.form, at.live, referenceRules);
    step.refs = kept.refs;
  }
  return step;
}

export async function planPush(
  env: WriteEnv,
  ops: readonly Candidate[],
  lock: SyncLock,
  { force = false, report }: PushOptions = {}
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
  type Pending = { type: 'pending'; op: FileOp; live: LiveRead; changes: Changes };
  const describe = async (op: Candidate, live: LiveRead) =>
    changesOf(
      lock[op.kind]?.[op.id]?.hash,
      liveHashOf(syncKind(op.kind), live),
      await fileHash(op)
    );
  async function planOp(op: Candidate): Promise<Step | Pending | undefined> {
    const target = syncKind(op.kind);
    if (op.type === 'missing') {
      if (gone.has(op))
        return {
          type: 'unlock',
          op,
          plan: undefined,
          changes: await describe(op, { absent: true })
        };
      const live = liveOf.get(op);
      return (
        live && {
          type: 'delete',
          op,
          changes: await describe(op, live),
          plan: await planApply(env, target, true, op.id, undefined, { live })
        }
      );
    }
    const skip = await skipped(env, op, lock, readItem, force);
    if (skip) return skip;
    const { live } = await current(env, op, lock, readItem);
    const changes = await describe(op, live);
    if (live.absent && !target.write.canCreate) {
      if (lock[op.kind]?.[op.id] !== undefined) {
        throw new ConflictError(
          `${op.kind} "${op.id}" no longer exists in Home Assistant`,
          'Restore it there, or run `hactl sync pull` to drop its file and lock entry.'
        );
      }
      if (target.sync.awaitsEntities === true) return { type: 'pending', op, live, changes };
    }
    const plan = await planApply(env, target, false, op.id, op.input, {
      deferReferences: true,
      live
    });
    return { type: plan.operation === 'noop' ? 'refresh' : 'write', op, plan, changes };
  }

  /* eslint-disable no-await-in-loop -- Take plans in scan order, so the first failure is always the same. */
  const deferred: Pending[] = [];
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
    for (const { op, live, changes } of deferred) {
      try {
        if (!creates) throw new NotFoundError(`${op.kind} "${op.id}" does not exist`);
        planned.push({
          type: 'deferred',
          op,
          changes,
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
      if (step.type === 'skip') step.issues = rows.map(({ ref }) => ref);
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
  const conflicts = ordered.filter(
    ({ plan, changes }) => plan && plan.operation !== 'noop' && isConflict(changes)
  );
  const checks = planned.flatMap((step): Checked[] => {
    if (step.type !== 'skip') return step.plan ? [step.plan] : [];
    const { op, issues } = step;
    return [{ kind: syncKind(op.kind), id: op.id, issues, errors: undefined }];
  });
  return { ordered, conflicts, checks };
}
export type PushPlan = Awaited<ReturnType<typeof planPush>>;
