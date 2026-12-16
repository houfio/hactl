import { resolve } from 'node:path';
import {
  ConflictError,
  ConfigInvalidError,
  HaError,
  NotFoundError,
  UsageError
} from '../core/errors.ts';
import { compact } from '../core/util.ts';
import { withHa } from '../ha/http.ts';
import { requireSshTarget } from '../ha/ssh.ts';
import { referenceRules, writableKind, writableKinds, type ApplyKind } from '../kinds/index.ts';
import type { Writable, WriteEnv } from '../kinds/kind.ts';
import { resolveActiveContext } from '../local/active.ts';
import { readYamlInput } from './input.ts';
import { liveReferences, unknownRefs, type ReferenceSets } from './refs.ts';
import { configHash, formDiff } from './store.ts';
import type {
  ResourceEnv,
  ConfigProblem,
  Desired,
  LiveRead,
  PresentLive,
  WriteResult
} from './types.ts';

export interface ApplyFlags {
  readonly file?: string;
  readonly dir?: string;
  readonly delete?: boolean;
  readonly dryRun?: boolean;
  readonly ifHash?: string;
  readonly allowUnknownRefs?: boolean;
}

const sameForm = (a: unknown, b: unknown): boolean => configHash(a) === configHash(b);

const issueList = (issues: readonly { path: string; kind: string; id: string }[]) =>
  issues.map((issue) => compact({ path: issue.path, kind: issue.kind, reference: issue.id }));

const dirKinds = writableKinds
  .filter((kind) => kind.write.input.type === 'dir')
  .map((kind) => kind.name);

function checkFlags(kind: Writable, flags: ApplyFlags, id: string): void {
  const { input } = kind.write;
  const target = kind.singleton ? kind.name : `${kind.name} ${id}`;
  if (flags.dir !== undefined && input.type !== 'dir') {
    throw new UsageError(`--dir only applies to ${dirKinds.join(', ')}`);
  }
  if (flags.file !== undefined && input.type === 'dir') {
    throw new UsageError(`${kind.name} takes --dir <path>, not --file`);
  }
  if (input.type === 'none') {
    if (flags.file !== undefined || flags.dir !== undefined) {
      throw new UsageError(`apply ${kind.name} only takes --delete`);
    }
    if (flags.delete !== true) {
      throw new UsageError(`apply ${kind.name} ${id} requires --delete`);
    }
    return;
  }
  if (flags.delete === true && !kind.write.canDelete) {
    throw new UsageError(`apply ${target} does not support --delete`);
  }
  const inputFlag = input.type === 'dir' ? '--dir <path>' : '--file <path|->';
  const hasInput = input.type === 'dir' ? flags.dir !== undefined : flags.file !== undefined;
  if (hasInput === (flags.delete === true)) {
    throw new UsageError(
      kind.write.canDelete
        ? `apply ${kind.name} ${id} requires exactly one of ${inputFlag} or --delete`
        : `apply ${target} requires ${inputFlag}`
    );
  }
}

/** Compares the read-back (or a fresh live read) to the desired form; deletes must read absent. */
async function verifyWrite(
  env: WriteEnv,
  kind: Writable,
  id: string,
  desired: Desired | undefined,
  result: WriteResult
): Promise<PresentLive | undefined> {
  const back = result.back ?? (await kind.write.read(env, id));
  if (desired === undefined) {
    if (!back.absent) {
      throw new HaError(`${kind.name} "${id}" still exists after its delete was accepted`);
    }
    return undefined;
  }
  if (back.absent) {
    throw new HaError(`${kind.name} "${id}" does not exist after its write was accepted`);
  }
  if (!sameForm(back.form, desired.form)) {
    const paths = formDiff(back.form, desired.form).map((entry) => entry.path);
    throw new HaError(
      `${kind.name} "${id}" did not verify: ${paths.join(', ') || 'the stored form'} differs`
    );
  }
  return back;
}

type ApplyOperation = 'create' | 'update' | 'delete' | 'noop';

/** The planned outcome of one apply, before any write. `sync push` reuses this in-process. */
export interface ApplyPlan {
  readonly kind: Writable;
  readonly id: string;
  readonly live: LiveRead;
  readonly desired: Desired | undefined;
  readonly operation: ApplyOperation;
  readonly issues: readonly { path: string; kind: string; id: string }[];
  /** Problems HA's validator reported; undefined when the kind has no validate hook or desired is undefined. */
  readonly errors: readonly ConfigProblem[] | undefined;
}

/** The `config_invalid` an invalid plan refuses with; `sync push` reuses it for the same error. */
function invalidConfigError(plan: ApplyPlan): ConfigInvalidError {
  const problems = plan.errors ?? [];
  const first = problems[0]!;
  const more = problems.length > 1 ? ` (and ${problems.length - 1} more)` : '';
  return new ConfigInvalidError(
    `${plan.kind.name} "${plan.id}" is invalid: ${first.path}: ${first.message}${more}`,
    'Repeat the same command with --dry-run to inspect validation errors.'
  );
}

// Check the entire batch for invalid configs before rejecting a missing reference.
export function validatePlans(plans: readonly ApplyPlan[], allowUnknownRefs = false): void {
  const invalid = plans.find((plan) => plan.errors?.length);
  if (invalid) throw invalidConfigError(invalid);
  if (allowUnknownRefs) return;
  for (const plan of plans) {
    const ref = plan.issues[0];
    if (ref)
      throw new NotFoundError(
        `${ref.kind} "${ref.id}" referenced at ${ref.path} does not exist`,
        'Pass --allow-unknown-refs to write it anyway.'
      );
  }
}

/** Options `sync push` passes to planApply; `hactl apply` uses none. */
interface PlanOptions {
  /** Reference id sets including the ids the same push provides. */
  readonly refSets?: ReferenceSets | undefined;
  /** A live read the caller already made; skips the read. */
  readonly live?: LiveRead | undefined;
  /** Plans an absent non-creatable item as `update` instead of not_found (pending entity). */
  readonly pending?: boolean | undefined;
}

/** Plans one apply without writing; `sync push` passes `refSets` that include its own creates. */
export async function planApply(
  env: WriteEnv,
  kind: Writable,
  remove: boolean,
  id: string,
  input: unknown,
  options: PlanOptions = {}
): Promise<ApplyPlan> {
  const live = options.live ?? (await kind.write.read(env, id));
  const notFound = () => new NotFoundError(`${kind.name} "${id}" does not exist`);
  if (remove && live.absent) {
    throw notFound();
  }
  if (!live.absent && live.readOnly !== undefined) {
    throw new ConflictError(
      `${kind.name} "${id}" is ${live.readOnly} and cannot be written with hactl apply`
    );
  }
  if (live.absent && !remove && !kind.write.canCreate && options.pending !== true) {
    throw notFound();
  }
  const desired = remove ? undefined : await kind.write.prepare(id, input, live, referenceRules);
  const errors = desired === undefined ? undefined : await kind.write.validate?.(env, id, desired);
  const issues =
    desired === undefined || desired.refs.length === 0
      ? []
      : unknownRefs(desired.refs, options.refSets ?? (await liveReferences(env.session)));
  const operation: ApplyOperation =
    desired === undefined
      ? 'delete'
      : live.absent
        ? options.pending === true
          ? 'update'
          : 'create'
        : sameForm(live.form, desired.form) && desired.changed !== true
          ? 'noop'
          : 'update';
  await kind.write.check?.(env, id, operation === 'noop' ? 'update' : operation, live, desired);
  return { kind, id, live, desired, operation, issues, errors };
}

/** The dry-run preview object for a plan, as `apply --dry-run` prints it. */
export async function previewPlan(env: WriteEnv, plan: ApplyPlan) {
  const { kind, id, live, desired, operation, issues, errors } = plan;
  const { diff, ...extras } =
    kind.write.diff === undefined
      ? { diff: formDiff(live.absent ? {} : live.form, desired?.form ?? {}) }
      : await kind.write.diff(env, id, live, desired);
  return compact({
    operation,
    kind: kind.name,
    id,
    hash: live.absent ? undefined : live.hash,
    diff,
    issues: issueList(issues),
    errors,
    ...extras,
    ...(desired?.preview ?? {})
  });
}

/** Executes a planned write and verifies the read-back, which it returns (absent after a delete). */
export async function commitPlan(
  env: WriteEnv,
  plan: ApplyPlan
): Promise<{ id: string; back: PresentLive | undefined; extras: Record<string, unknown> }> {
  const { kind, id, live, desired } = plan;
  const result = await kind.write.write(env, id, desired, live);
  const writtenId = result.id ?? id;
  const back = await verifyWrite(env, kind, writtenId, desired, result);
  return { id: writtenId, back, extras: { ...(result.extras ?? {}) } };
}

/** The full apply pipeline once flags, input and environment are set. */
async function applyItem(
  env: WriteEnv,
  kind: Writable,
  flags: ApplyFlags,
  id: string,
  input: unknown
) {
  const plan = await planApply(env, kind, flags.delete === true, id, input);
  const { live, operation } = plan;
  if (flags.dryRun === true) {
    return previewPlan(env, plan);
  }
  validatePlans([plan], flags.allowUnknownRefs);
  if (
    flags.ifHash !== undefined &&
    operation !== 'noop' &&
    (live.absent || live.hash !== flags.ifHash)
  ) {
    throw new ConflictError(
      `${kind.name} "${id}" changed since the --if-hash hash was read`,
      `Repeat with ${flags.delete ? '--delete' : flags.dir !== undefined ? 'the same --dir' : flags.file === '-' ? '--file - (pipe the input again)' : 'the same --file'} and --dry-run, omitting --if-hash.`
    );
  }
  if (operation === 'noop') {
    return compact({
      operation,
      kind: kind.name,
      id,
      hash: live.absent ? undefined : live.hash,
      verified: true
    });
  }
  const { id: writtenId, back, extras } = await commitPlan(env, plan);
  return compact({
    operation,
    kind: kind.name,
    id: writtenId,
    hash: back?.hash,
    verified: true,
    ...extras
  });
}

/** Parses --file/--dir before connecting so input refusals are usage_error. */
async function readInput(
  context: ResourceEnv & { readStdin: () => Promise<string> },
  kind: Writable,
  flags: ApplyFlags
): Promise<unknown> {
  const { input } = kind.write;
  if (input.type === 'dir' && flags.dir !== undefined) {
    const source = await input.read(resolve(context.cwd, flags.dir));
    if (source === undefined) {
      throw new UsageError(`${kind.name} source ${flags.dir}: does not exist`);
    }
    return source;
  }
  if (input.type === 'file' && flags.file !== undefined) {
    return readYamlInput(context, flags.file);
  }
  return undefined;
}

export async function runApply(
  context: ResourceEnv & { readStdin: () => Promise<string> },
  flags: ApplyFlags,
  name: ApplyKind,
  id: string
) {
  // The positional parser validated `name` with isApplyKind.
  const kind = writableKind(name);
  checkFlags(kind, flags, id);
  kind.write.checkId(id);
  const input = flags.delete === true ? undefined : await readInput(context, kind, flags);
  const active = await resolveActiveContext(context);
  if (kind.write.usesSsh === true) {
    requireSshTarget(active.context);
  }
  return withHa(
    context,
    async ({ session }) => applyItem({ context, active, session }, kind, flags, id, input),
    active
  );
}
