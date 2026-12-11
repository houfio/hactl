import { resolve } from 'node:path';
import { resolveActiveContext } from './active.ts';
import { liveReferences, unknownRefs, type ReferenceSets } from './config-refs.ts';
import { configHash, formDiff } from './config-store.ts';
import { printJson, type HactlContext } from './context.ts';
import { ConflictError, HaError, NotFoundError, UsageError } from './errors.ts';
import { withHa } from './ha.ts';
import { readYamlInput } from './input.ts';
import { localManifest } from './kinds/component.ts';
import {
  adapters,
  type ApplyEnv,
  type Desired,
  type KindAdapter,
  type LiveRead,
  type WriteResult
} from './kinds/index.ts';
import { compact } from './resources.ts';
import { requireSshTarget } from './ssh.ts';

export { adapters, applyKinds, isApplyKind, type ApplyKind } from './kinds/index.ts';
export type { ApplyEnv, Desired, KindAdapter, LiveRead, WriteResult } from './kinds/index.ts';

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

function checkFlags(adapter: KindAdapter, flags: ApplyFlags, id: string): void {
  const { kind } = adapter;
  if (flags.dir !== undefined && adapter.input !== 'dir') {
    throw new UsageError('--dir only applies to component');
  }
  if (flags.file !== undefined && adapter.input === 'dir') {
    throw new UsageError('component takes --dir <path>, not --file');
  }
  if (adapter.input === 'none') {
    if (flags.file !== undefined || flags.dir !== undefined) {
      throw new UsageError(`apply ${kind} only takes --delete`);
    }
    if (flags.delete !== true) {
      throw new UsageError(`apply ${kind} ${id} requires --delete`);
    }
    return;
  }
  if (flags.delete === true && !adapter.canDelete) {
    throw new UsageError(`apply ${kind} ${id} does not support --delete`);
  }
  const inputFlag = adapter.input === 'dir' ? '--dir <path>' : '--file <path|->';
  const hasInput = adapter.input === 'dir' ? flags.dir !== undefined : flags.file !== undefined;
  if (hasInput === (flags.delete === true)) {
    throw new UsageError(`apply ${kind} ${id} requires exactly one of ${inputFlag} or --delete`);
  }
}

/** Compares the read-back (or a fresh live read) to the desired form; deletes must read absent. */
async function verifyWrite(
  env: ApplyEnv,
  adapter: KindAdapter,
  id: string,
  desired: Desired | undefined,
  result: WriteResult
): Promise<string | undefined> {
  const { kind } = adapter;
  const back = result.back ?? (await adapter.read(env, id));
  if (desired === undefined) {
    if (!back.absent) {
      throw new HaError(`${kind} "${id}" still exists after its delete was accepted`);
    }
    return undefined;
  }
  if (back.absent) {
    throw new HaError(`${kind} "${id}" does not exist after its write was accepted`);
  }
  if (!sameForm(back.form, desired.form)) {
    const paths = formDiff(back.form, desired.form).map((entry) => entry.path);
    throw new HaError(
      `${kind} "${id}" did not verify: ${paths.join(', ') || 'the stored form'} differs`
    );
  }
  return back.hash;
}

export type ApplyOperation = 'create' | 'update' | 'delete' | 'noop';

/** The planned outcome of one apply, before any write. `sync push` reuses this in-process. */
export interface ApplyPlan {
  readonly adapter: KindAdapter;
  readonly id: string;
  readonly live: LiveRead;
  readonly desired: Desired | undefined;
  readonly operation: ApplyOperation;
  readonly issues: readonly { path: string; kind: string; id: string }[];
}

/** Plans one apply without writing; `sync push` passes `refSets` that include its own creates. */
export async function planApply(
  env: ApplyEnv,
  adapter: KindAdapter,
  remove: boolean,
  id: string,
  input: unknown,
  refSets?: ReferenceSets
): Promise<ApplyPlan> {
  const { kind } = adapter;
  const live = await adapter.read(env, id);
  const notFound = () => new NotFoundError(`${kind} "${id}" does not exist`);
  if (remove && live.absent) {
    throw notFound();
  }
  if (!live.absent && live.readOnly !== undefined) {
    throw new ConflictError(
      `${kind} "${id}" is ${live.readOnly} and cannot be written with hactl apply`
    );
  }
  if (live.absent && !remove && !adapter.canCreate) {
    throw notFound();
  }
  const desired = remove ? undefined : await adapter.prepare(env, id, input, live);
  const issues =
    desired === undefined || desired.refs.length === 0
      ? []
      : unknownRefs(desired.refs, refSets ?? (await liveReferences(env.session!)));
  const operation: ApplyOperation = remove
    ? 'delete'
    : live.absent
      ? 'create'
      : sameForm(live.form, desired!.form) && desired!.changed !== true
        ? 'noop'
        : 'update';
  await adapter.check?.(env, id, operation === 'noop' ? 'update' : operation, live, desired);
  return { adapter, id, live, desired, operation, issues };
}

/** The dry-run preview object for a plan, as `apply --dry-run` prints it. */
export async function previewPlan(
  env: ApplyEnv,
  plan: ApplyPlan
): Promise<Record<string, unknown>> {
  const { adapter, id, live, desired, operation, issues } = plan;
  const { diff, ...extras } =
    adapter.diff === undefined
      ? { diff: formDiff(live.absent ? {} : live.form, desired?.form ?? {}) }
      : await adapter.diff(env, id, live, desired);
  return compact({
    operation,
    kind: adapter.kind,
    id,
    hash: live.absent ? undefined : live.hash,
    diff,
    issues: issueList(issues),
    ...extras,
    ...(desired?.preview ?? {})
  });
}

/** Executes a planned write and verifies the read-back; returns the resulting hash and extras. */
export async function commitPlan(
  env: ApplyEnv,
  plan: ApplyPlan
): Promise<{ id: string; hash: string | undefined; extras: Record<string, unknown> }> {
  const { adapter, id, live, desired } = plan;
  const result = await adapter.write(env, id, desired, live);
  const writtenId = result.id ?? id;
  const hash = await verifyWrite(env, adapter, writtenId, desired, result);
  return { id: writtenId, hash, extras: { ...(result.extras ?? {}) } };
}

/** The full apply pipeline once flags, input and environment are set. */
async function applyItem(
  env: ApplyEnv,
  adapter: KindAdapter,
  flags: ApplyFlags,
  id: string,
  input: unknown
): Promise<void> {
  const { context } = env;
  const { kind } = adapter;
  const plan = await planApply(env, adapter, flags.delete === true, id, input);
  const { live, operation, issues } = plan;
  if (flags.dryRun === true) {
    printJson(context, await previewPlan(env, plan));
    return;
  }
  if (issues.length > 0 && flags.allowUnknownRefs !== true) {
    const ref = issues[0]!;
    throw new NotFoundError(
      `${ref.kind} "${ref.id}" referenced at ${ref.path} does not exist`,
      'Pass --allow-unknown-refs to write it anyway.'
    );
  }
  if (
    flags.ifHash !== undefined &&
    operation !== 'noop' &&
    (live.absent || live.hash !== flags.ifHash)
  ) {
    throw new ConflictError(
      `${kind} "${id}" changed since the --if-hash hash was read`,
      `Preview it again with \`hactl apply ${kind} ${id} --dry-run\`.`
    );
  }
  if (operation === 'noop') {
    printJson(
      context,
      compact({ operation, kind, id, hash: live.absent ? undefined : live.hash, verified: true })
    );
    return;
  }
  const { id: writtenId, hash, extras } = await commitPlan(env, plan);
  printJson(context, compact({ operation, kind, id: writtenId, hash, verified: true, ...extras }));
}

/** Parses --file/--dir before connecting so input refusals are usage_error. */
async function readInput(
  context: HactlContext,
  adapter: KindAdapter,
  flags: ApplyFlags
): Promise<unknown> {
  if (adapter.input === 'dir') {
    const dir = resolve(context.cwd, flags.dir!);
    const manifest = await localManifest(dir);
    if (manifest.absent) {
      throw new UsageError(`component source ${flags.dir}: does not exist`);
    }
    return { dir, manifest };
  }
  return readYamlInput(context, flags.file!);
}

export async function runApply(
  context: HactlContext,
  flags: ApplyFlags,
  kind: string,
  id: string
): Promise<void> {
  const adapter = adapters[kind as keyof typeof adapters];
  checkFlags(adapter, flags, id);
  adapter.checkId(id);
  const input = flags.delete === true ? undefined : await readInput(context, adapter, flags);
  const active = await resolveActiveContext(context);
  if (adapter.usesSsh === true) {
    requireSshTarget(active.context);
  }
  await withHa(
    context,
    async ({ session }) => applyItem({ context, active, session }, adapter, flags, id, input),
    active
  );
}
