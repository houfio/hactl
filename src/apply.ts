import { resolve } from 'node:path';
import { resolveActiveContext, type ActiveContext } from './active.ts';
import { liveReferences, unknownRefs, type ReferenceSets } from './commands/config-refs.ts';
import { componentApplyAdapter, localManifest } from './components.ts';
import { configDiff, configHash, configKinds, type Reference } from './config-store.ts';
import { printJson, type HactlContext } from './context.ts';
import { dashboardApplyAdapter } from './dashboards.ts';
import { editorApplyAdapter } from './editor-apply.ts';
import { ConflictError, HaError, NotFoundError, UsageError } from './errors.ts';
import { withHa } from './ha.ts';
import { helperApplyAdapter } from './helpers.ts';
import { readYamlInput } from './input.ts';
import { integrationApplyAdapter } from './integrations.ts';
import { registryApplyAdapter } from './registry-items.ts';
import { compact } from './resources.ts';
import type { HaSession } from './ws.ts';

/** Everything an adapter needs besides its own arguments. */
export interface ApplyEnv {
  readonly context: HactlContext;
  readonly active: ActiveContext;
  /** Present for kinds whose `session` mode asked for one. */
  readonly session?: HaSession;
}

export type LiveRead =
  | {
      readonly absent: true;
      /** Adapter-private live state carried to check/write/verify. */
      readonly raw?: unknown;
    }
  | {
      readonly absent: false;
      /** The item in file form: what `--file` describes, canonical for hashing. */
      readonly form: unknown;
      readonly hash: string;
      /** Set when the item exists but hactl cannot write it (YAML-defined). */
      readonly readOnly?: string | undefined;
      /** Adapter-private live state carried to check/write/verify. */
      readonly raw?: unknown;
    };

export interface Desired {
  /** Canonical file form of the item after the write. */
  readonly form: unknown;
  /** Adapter-private write payload (merged params, file bytes, ...). */
  readonly write?: unknown;
  /** Literal references the desired form makes; the flow checks them live. */
  readonly refs: readonly Reference[];
  /** Set when the write has work an equal file form hides (entity rename). */
  readonly changed?: boolean;
  /** Extra fields merged into the dry-run preview (`entityId`, ...). */
  readonly preview?: Readonly<Record<string, unknown>> | undefined;
}

export interface WriteResult {
  /** The id the write actually produced, when HA assigns it (name-derived creates). */
  readonly id?: string;
  /** Extra fields merged into the result (`requireRestart`, `restartRequired`). */
  readonly extras?: Readonly<Record<string, unknown>>;
  /** The read-back the write already made; skips the verify read. */
  readonly back?: LiveRead;
}

interface DiffEntry {
  readonly path: string;
  readonly live?: unknown;
  readonly local?: unknown;
}

export interface KindAdapter {
  readonly kind: string;
  /** What input flag the kind takes; 'delete-only' kinds accept nothing else. */
  readonly input: 'file' | 'dir' | 'delete-only';
  readonly canCreate: boolean;
  readonly canDelete: boolean;
  /** 'delete' opens the HA websocket only for `--delete` (component needs it for the entry check). */
  readonly session: 'always' | 'delete' | 'never';
  checkId(id: string): void;
  readLive(env: ApplyEnv, id: string): Promise<LiveRead>;
  /** Turns the parsed input plus the live item into the desired file form and write payload. */
  prepare(env: ApplyEnv, id: string, input: unknown, live: LiveRead): Promise<Desired>;
  /** Kind guards beyond references: collisions, read-only items, delete blocks. */
  check?(
    env: ApplyEnv,
    id: string,
    operation: 'create' | 'update' | 'delete',
    live: LiveRead,
    desired: Desired | undefined
  ): Promise<void>;
  /** The dry-run `diff` payload; default diffs live and desired file forms path-wise. */
  diff?(env: ApplyEnv, live: LiveRead, desired: Desired | undefined): Promise<unknown>;
  /** Extra fields merged into a delete's dry-run preview (`affected`, `entry`, ...). */
  deletePreview?(env: ApplyEnv, live: LiveRead, id: string): Promise<Record<string, unknown>>;
  write(
    env: ApplyEnv,
    id: string,
    desired: Desired | undefined,
    live: LiveRead
  ): Promise<WriteResult>;
  /** File-form differences with `live`/`local` values, used by the default diff and verify. */
  diffForms?(liveForm: unknown, desiredForm: unknown): DiffEntry[];
  /** File-form equality for the noop check and the read-back verify. */
  same?(liveForm: unknown, desiredForm: unknown): boolean;
  /** The not_found error when the kind needs an existing item. */
  absentError?(id: string): Error;
}

export interface ApplyFlags {
  readonly file?: string;
  readonly dir?: string;
  readonly delete?: boolean;
  readonly dryRun?: boolean;
  readonly ifHash?: string;
  readonly allowUnknownRefs?: boolean;
}

const sameForm = (a: unknown, b: unknown): boolean => configHash(a) === configHash(b);

const issueList = (issues: readonly Reference[]) =>
  issues.map((issue) => compact({ path: issue.path, kind: issue.kind, reference: issue.id }));

function checkFlags(adapter: KindAdapter, flags: ApplyFlags, id: string): void {
  const { kind } = adapter;
  if (flags.dir !== undefined && adapter.input !== 'dir') {
    throw new UsageError('--dir only applies to component');
  }
  if (flags.file !== undefined && adapter.input === 'dir') {
    throw new UsageError('component takes --dir <path>, not --file');
  }
  if (adapter.input === 'delete-only') {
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

const diffForms = (
  adapter: KindAdapter,
  live: LiveRead,
  desired: Desired | undefined
): DiffEntry[] =>
  adapter.diffForms === undefined
    ? configDiff(live.absent ? {} : live.form, desired?.form ?? {}).map((entry) =>
        compact({ path: entry.path, live: entry.before, local: entry.after })
      )
    : adapter.diffForms(live.absent ? {} : live.form, desired?.form ?? {});

/** Compares the read-back (or a fresh live read) to the desired form; deletes must read absent. */
async function verifyWrite(
  env: ApplyEnv,
  adapter: KindAdapter,
  id: string,
  desired: Desired | undefined,
  result: WriteResult
): Promise<string | undefined> {
  const { kind } = adapter;
  const back = result.back ?? (await adapter.readLive(env, id));
  if (desired === undefined) {
    if (!back.absent) {
      throw new HaError(`${kind} "${id}" still exists after its delete was accepted`);
    }
    return undefined;
  }
  if (back.absent) {
    throw new HaError(`${kind} "${id}" does not exist after its write was accepted`);
  }
  const same = adapter.same ?? sameForm;
  if (!same(back.form, desired.form)) {
    const paths = diffForms(adapter, back, desired).map((entry) => entry.path);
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
  readonly issues: readonly Reference[];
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
  const live = await adapter.readLive(env, id);
  const absentError = () =>
    adapter.absentError?.(id) ?? new NotFoundError(`${kind} "${id}" does not exist`);
  if (remove && live.absent) {
    throw absentError();
  }
  if (!live.absent && live.readOnly !== undefined) {
    throw new ConflictError(
      `${kind} "${id}" is ${live.readOnly} and cannot be written with hactl apply`
    );
  }
  if (live.absent && !remove && !adapter.canCreate) {
    throw absentError();
  }
  const desired = remove ? undefined : await adapter.prepare(env, id, input, live);
  const issues =
    desired === undefined || desired.refs.length === 0 || env.session === undefined
      ? []
      : unknownRefs(desired.refs, refSets ?? (await liveReferences(env.session)));
  const same = adapter.same ?? sameForm;
  const operation: ApplyOperation = remove
    ? 'delete'
    : live.absent
      ? 'create'
      : same(live.form, desired!.form) && desired!.changed !== true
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
  return compact({
    operation,
    kind: adapter.kind,
    id,
    hash: live.absent ? undefined : live.hash,
    diff:
      adapter.diff === undefined
        ? diffForms(adapter, live, desired)
        : await adapter.diff(env, live, desired),
    issues: issueList(issues),
    ...(desired?.preview ??
      (operation === 'delete' ? ((await adapter.deletePreview?.(env, live, id)) ?? {}) : {}))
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

export const applyKinds = [
  ...configKinds,
  'helper',
  'dashboard',
  'area',
  'floor',
  'label',
  'entity',
  'device',
  'integration',
  'component'
] as const;
export type ApplyKind = (typeof applyKinds)[number];

export const adapters: Record<ApplyKind, KindAdapter> = {
  automation: editorApplyAdapter('automation'),
  script: editorApplyAdapter('script'),
  scene: editorApplyAdapter('scene'),
  helper: helperApplyAdapter,
  dashboard: dashboardApplyAdapter,
  area: registryApplyAdapter('area'),
  floor: registryApplyAdapter('floor'),
  label: registryApplyAdapter('label'),
  entity: registryApplyAdapter('entity'),
  device: registryApplyAdapter('device'),
  integration: integrationApplyAdapter,
  component: componentApplyAdapter
};

export const isApplyKind = (kind: string): kind is ApplyKind =>
  (applyKinds as readonly string[]).includes(kind);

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
  kind: ApplyKind,
  id: string
): Promise<void> {
  const adapter = adapters[kind];
  checkFlags(adapter, flags, id);
  adapter.checkId(id);
  const input = flags.delete === true ? undefined : await readInput(context, adapter, flags);
  const active = await resolveActiveContext(context);
  const needsSession =
    adapter.session === 'always' || (adapter.session === 'delete' && flags.delete === true);
  if (needsSession) {
    await withHa(
      context,
      async ({ session }) => applyItem({ context, active, session }, adapter, flags, id, input),
      active
    );
  } else {
    await applyItem({ context, active }, adapter, flags, id, input);
  }
}
