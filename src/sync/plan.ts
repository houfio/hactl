import { planApply, type ApplyPlan, type Checked } from '../apply/apply.ts';
import { liveReferences, referenceLocation, unknownRefs } from '../apply/refs.ts';
import type { Reference } from '../apply/store.ts';
import type { ConfigProblem, LiveRead } from '../apply/types.ts';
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
import { ahead, itemReader } from './ahead.ts';
import { compare, isConflict, type Changes } from './changes.ts';
import type { SyncLock } from './lock.ts';
import { itemPath, type Target } from './workspace.ts';

export type Candidate = Target &
  ({ type: 'file'; input: unknown; hash: () => Promise<string> } | { type: 'missing' });

export type Warning = ConfigProblem | ReturnType<typeof referenceLocation>;

export type Step = { readonly op: Candidate; readonly changes: Changes } & (
  | {
      type: 'skip';
      plan: undefined;
      /** What the item that stays in HA uses, and which of it this push would delete. */
      refs: readonly Reference[];
      issues: readonly Reference[];
    }
  | { type: 'unlock'; plan: undefined }
  | {
      type: 'refresh';
      plan: ApplyPlan;
      waiting?: Reference[];
      /** Problems of a file that push does not write, so they block nothing. */
      warnings: readonly Warning[];
    }
  | { type: 'write' | 'delete'; plan: ApplyPlan; waiting?: Reference[] }
  | { type: 'deferred'; plan: ApplyPlan; input: unknown }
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

interface PushOptions {
  /** Also send files whose item changed only in HA. */
  readonly force?: boolean | undefined;
  /** Collects problems of single items instead of stopping at the first. */
  readonly report?: ((op: Candidate, error: HactlError) => void) | undefined;
}

/** The references of an item as it is in HA. */
async function liveRefs({ kind, id }: Target, live: LiveRead) {
  const { write } = syncKind(kind);
  if (live.absent || live.readOnly !== undefined || write.input.type !== 'file') return [];
  return (await write.prepare(id, live.form, live, referenceRules)).refs;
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

  type Pending = {
    type: 'pending';
    op: Extract<Candidate, { type: 'file' }>;
    live: LiveRead;
    changes: Changes;
  };
  async function planOp(op: Candidate): Promise<Step | Pending> {
    const { kind, id } = op;
    const target = syncKind(kind);
    const entry = lock[kind]?.[id];
    const file = op.type === 'file' ? await op.hash() : undefined;
    const { live, changes } = await compare(env, op, entry, file, readItem);
    const renamed = changes.remote === 'renamed';
    if (!changes.local && changes.remote && (renamed || !force)) {
      const refs = await liveRefs({ kind, id: changes.newId ?? id }, live);
      return { type: 'skip', op, changes, plan: undefined, refs, issues: [] };
    }
    if (renamed)
      throw new ConflictError(
        `${kind} "${id}" was renamed to "${changes.newId}" in Home Assistant`,
        'Run `hactl sync pull` to move its file and lock entry.'
      );
    if (op.type === 'missing') {
      if (live.absent) return { type: 'unlock', op, changes, plan: undefined };
      if (target.sync.keep === true)
        throw new ConfigError(
          `${kind} "${id}" is locked but "${itemPath(kind, id)}" is missing: sync never deletes it`,
          `Restore the file, or remove "${id}" from the ${kind} lock entries using hactl sync forget ${kind}${target.singleton ? '' : ` ${id}`}.`
        );
      const plan = await planApply(env, target, true, id, undefined, { live });
      return { type: 'delete', op, changes, plan };
    }
    if (live.absent && !target.write.canCreate) {
      if (entry)
        throw new ConflictError(
          `${kind} "${id}" no longer exists in Home Assistant`,
          'Restore it there, or run `hactl sync pull` to drop its file and lock entry.'
        );
      if (target.sync.awaitsEntities === true) return { type: 'pending', op, live, changes };
    }
    const plan = await planApply(env, target, false, id, op.input, {
      deferReferences: true,
      live
    });
    return plan.operation === 'noop'
      ? { type: 'refresh', op, changes, plan, warnings: [] }
      : { type: 'write', op, changes, plan };
  }

  /* eslint-disable no-await-in-loop -- Take plans in scan order, so the first failure is always the same. */
  const deferred: Pending[] = [];
  const planned: Step[] = [];
  const planAhead = ahead(ops, planOp);
  for (const op of ops) {
    try {
      const step = await planAhead(op);
      if (step.type === 'pending') deferred.push(step);
      else planned.push(step);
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
    for (const step of planned) {
      if (step.type !== 'refresh') continue;
      step.warnings = step.plan.errors ?? [];
      step.plan = { ...step.plan, errors: undefined };
    }
    const findings = await resolveReferences(env, planned);
    for (const [step, rows] of Map.groupBy(findings, (row) => row.step)) {
      if (step.type === 'skip') step.issues = rows.map(({ ref }) => ref);
      if (!step.plan) continue;
      const issues: Reference[] = [];
      for (const { ref, status } of rows) {
        if (step.type !== 'deferred' && status === 'entity_registration') {
          (step.waiting ??= []).push(ref);
          if (mayRegister(step.op, ref)) waitsOnPeer.add(step);
        } else if (step.type === 'refresh' && status !== 'removed')
          step.warnings = [...step.warnings, referenceLocation(ref)];
        else issues.push(ref);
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
