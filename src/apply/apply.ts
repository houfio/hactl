import { resolve } from 'node:path';
import {
  ConflictError,
  ConfigInvalidError,
  HactlError,
  HaError,
  NotFoundError,
  UsageError
} from '../core/errors.ts';
import { compact } from '../core/util.ts';
import { freshReader, withHa } from '../ha/http.ts';
import {
  applicableKinds,
  referenceRules,
  writableKind,
  type WritableKind
} from '../kinds/index.ts';
import { canApply, type Writable, type WriteEnv } from '../kinds/kind.ts';
import { resolveActiveContext } from '../local/active.ts';
import { readFileInput } from '../local/input.ts';
import { addImpact } from '../operations/impact.ts';
import { liveReferences, referenceLocation, unknownRefs } from './refs.ts';
import { configHash, formDiff } from './store.ts';
import type {
  ResourceEnv,
  ConfigProblem,
  Desired,
  LiveRead,
  PresentLive,
  WriteResult
} from './types.ts';

export interface WriteFlags {
  readonly references?: boolean;
  readonly file?: string;
  readonly dir?: string;
  readonly delete?: boolean;
  readonly dryRun?: boolean;
  readonly ifHash?: string;
  readonly allowUnknownRefs?: boolean;
}

const sameForm = (a: unknown, b: unknown): boolean => configHash(a) === configHash(b);

const dirKinds = applicableKinds
  .filter((kind) => kind.write.input.type === 'dir')
  .map((kind) => kind.name);

/** A failed read-back, e.g. of an expired login, must not look like a write that never happened. */
async function readBack(env: WriteEnv, kind: Writable, id: string) {
  try {
    return await kind.write.read(env, id);
  } catch (error) {
    if (error instanceof HactlError)
      error.message += `; ${kind.name} "${id}" was accepted by Home Assistant but not verified`;
    throw error;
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
  const back = result.back ?? (await readBack(env, kind, id));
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

/** What decides whether an item may be written. */
export type Checked = Pick<ApplyPlan, 'kind' | 'id' | 'issues' | 'errors'>;

/** The `config_invalid` an invalid plan refuses with; `sync push` reuses it for the same error. */
function invalidConfigError(plan: Checked): ConfigInvalidError {
  const problems = plan.errors ?? [];
  const first = problems[0]!;
  const more = problems.length > 1 ? ` (and ${problems.length - 1} more)` : '';
  return new ConfigInvalidError(
    `${plan.kind.name} "${plan.id}" is invalid: ${first.path}: ${first.message}${more}`,
    'Repeat the same command with --dry-run to inspect validation errors.'
  );
}

// Check the entire batch for invalid configs before rejecting a missing reference.
export function validatePlans(plans: readonly Checked[], allowUnknownRefs = false): void {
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

/** A caller can reuse an existing live read and include pending sync references. */
interface PlanOptions {
  readonly deferReferences?: boolean;
  /** A live read the caller already made; skips the read. */
  readonly live?: LiveRead | undefined;
  /** Plans an absent non-creatable item as `update` instead of not_found (pending entity). */
  readonly pending?: boolean | undefined;
}

/** Plans one apply without writing, including pending sync references. */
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
      `${kind.name} "${id}" is ${live.readOnly} and cannot be ${remove ? 'removed with hactl delete' : 'written with hactl apply'}`
    );
  }
  if (live.absent && !remove && !kind.write.canCreate && options.pending !== true) {
    throw notFound();
  }
  let desired: Desired | undefined;
  if (!remove) {
    if (!canApply(kind)) throw new UsageError(`${kind.name} supports deletion only`);
    desired = await kind.write.prepare(id, input, live, referenceRules);
  }
  const errors = desired === undefined ? undefined : await kind.write.validate?.(env, id, desired);
  const issues =
    options.deferReferences || desired === undefined || desired.refs.length === 0
      ? []
      : await unknownRefs(desired.refs, liveReferences(env.session, env.read));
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
    kind: kind.name,
    id,
    operation,
    hash: live.absent ? undefined : live.hash,
    diff,
    issues: issues.map(referenceLocation),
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

/** The shared write pipeline once flags, input and environment are set. */
async function writeItem(
  env: WriteEnv,
  kind: Writable,
  flags: WriteFlags,
  id: string,
  input: unknown
) {
  const remove = flags.delete === true;
  const guarded = flags.ifHash !== undefined && !flags.dryRun;
  const current = remove && guarded ? await kind.write.read(env, id) : undefined;
  if (current?.absent) {
    throw new ConflictError(
      `${kind.name} "${id}" no longer exists`,
      'Repeat delete with --dry-run, omitting --if-hash.'
    );
  }
  const plan = await planApply(env, kind, remove, id, input, { live: current });
  const { live, operation } = plan;
  if (flags.dryRun === true) {
    const preview = await previewPlan(env, plan);
    if (flags.references) await addImpact(env, [{ plan, preview }]);
    return preview;
  }
  validatePlans([plan], flags.allowUnknownRefs);
  if (
    flags.ifHash !== undefined &&
    operation !== 'noop' &&
    (live.absent || live.hash !== flags.ifHash)
  ) {
    throw new ConflictError(
      `${kind.name} "${id}" changed since the --if-hash hash was read`,
      remove
        ? 'Repeat delete with --dry-run, omitting --if-hash.'
        : `Repeat with ${flags.dir !== undefined ? 'the same --dir' : flags.file === '-' ? '--file - (pipe the input again)' : 'the same --file'} and --dry-run, omitting --if-hash.`
    );
  }
  if (operation === 'noop') {
    return compact({
      kind: kind.name,
      id,
      operation,
      hash: live.absent ? undefined : live.hash,
      verified: true
    });
  }
  const {
    id: writtenId,
    back,
    extras
  } = await commitPlan({ ...env, read: freshReader(env.session) }, plan);
  return compact({
    kind: kind.name,
    id: writtenId,
    operation,
    hash: back?.hash,
    verified: true,
    ...extras
  });
}

/** Parses --file/--dir before connecting so input refusals are usage_error. */
function inputPath(kind: Writable, id: string, flags: WriteFlags) {
  if (flags.delete) return;
  const { input } = kind.write;
  if (flags.allowUnknownRefs && !kind.write.checksReferences)
    throw new UsageError(
      `Remove --allow-unknown-refs: apply ${kind.name} does not check references`
    );
  const target = kind.singleton ? kind.name : `${kind.name} ${id}`;
  if (input.type === 'dir') {
    if (flags.file !== undefined)
      throw new UsageError(`${kind.name} takes --dir <path>, not --file`);
    if (flags.dir === undefined) throw new UsageError(`apply ${target} requires --dir <path>`);
    return flags.dir;
  }
  if (flags.dir !== undefined) throw new UsageError(`--dir only applies to ${dirKinds.join(', ')}`);
  if (flags.file === undefined) throw new UsageError(`apply ${target} requires --file <path|->`);
  return flags.file;
}

type WriteContext = ResourceEnv & { readStdin: (exact?: boolean) => Promise<string> };

async function readInput(context: WriteContext, kind: Writable, path: string) {
  const { input } = kind.write;
  switch (input.type) {
    case 'file':
      return readFileInput(context, path);
    case 'source':
      return readFileInput(context, path, input.parse);
    case 'dir': {
      const source = await input.read(resolve(context.cwd, path));
      if (source === undefined) throw new UsageError(`${kind.name} source ${path}: does not exist`);
      return source;
    }
  }
}

export async function runWrite(
  context: WriteContext,
  flags: WriteFlags,
  name: WritableKind,
  id: string
) {
  const kind = writableKind(name);
  if (flags.references && (!flags.dryRun || (!flags.delete && !kind.canRename)))
    throw new UsageError('--references requires --dry-run and a deletion or rename-capable kind');
  const path = inputPath(kind, id, flags);
  kind.write.checkId(id);
  const input = path === undefined ? undefined : await readInput(context, kind, path);
  const active = await resolveActiveContext(
    context,
    flags.dryRun === true ? 'read' : 'write',
    kind.write.usesSsh === true ? 'both' : 'api'
  );
  return withHa(
    context,
    async (ha) => writeItem({ context, ...ha }, kind, flags, id, input),
    active
  );
}
