import type { Reference, ReferenceRule } from '../apply/store.ts';
import type {
  ApplyEnv,
  ConfigProblem,
  Desired,
  LiveRead,
  PresentLive,
  WriteResult
} from '../apply/types.ts';
import type { ListFlags, SearchFields } from '../core/list.ts';
import type { HaReader } from '../ha/http.ts';
import type { HaSession } from '../ha/websocket.ts';
import type { EvidenceDocument } from '../local/evidence.ts';

/** The env write specs run in: apply and sync always open a session. */
export interface WriteEnv extends ApplyEnv {
  readonly session: HaSession;
  readonly read: HaReader;
}

export type GetEnv = WriteEnv;

/** The session an engine opened plus its cached reads. */
export interface HaEnv {
  readonly session: HaSession;
  readonly read: HaReader;
}

export type ResourceFilter = { readonly brief: string } & (
  | { type: 'switch' }
  | { type: 'text'; placeholder: string }
  | { type: 'choice'; values: readonly string[] }
);
type Filter<T> = ResourceFilter &
  ([T] extends [boolean]
    ? { type: 'switch' }
    : string extends T
      ? { type: 'text' }
      : { type: 'choice'; values: readonly T[] });
export type Filters<F> = {
  readonly [K in Exclude<keyof F, keyof ListFlags>]-?: Filter<NonNullable<F[K]>>;
};
export interface KindGetBase<
  F extends ListFlags,
  I extends { readonly id?: string | undefined },
  E
> {
  /** Summary in the resource command listing. */
  readonly brief: string;
  readonly examples?: readonly string[];
  readonly notice?: string;
  readonly help: string;
  /** Positional id brief, e.g. 'Device ID'. */
  readonly idBrief: string;
  /** Positional id placeholder; defaults to 'id'. */
  readonly idPlaceholder?: string;
  /** The noun in `not_found` errors; defaults to the kind name. */
  readonly itemLabel?: string;
  readonly flags?: Filters<F>;
  readonly groupOptions?: boolean;
  /** Pre-connection validation beyond the built-in checkListFlags, e.g. diagnostics rules. */
  check?(flags: F, id: string | undefined): void;
  /** The full items, sorted; `id` is set for single-item mode and may steer the reads. */
  list(env: E, flags: F, id: string | undefined): Promise<readonly I[]>;
  /** Fields printed per list item. */
  readonly summary: readonly (keyof I)[];
  /**
   * Enriches the printed slice in list mode (e.g. per-item hashes over the config
   * API); never runs for --count or an ID.
   */
  enrich?(env: E, items: readonly I[]): Promise<readonly I[]>;
  /** Single-item output replacing the list lookup; undefined falls back to findById over list(). */
  one?(env: E, id: string, flags: F): Promise<unknown>;
}

/** Session kinds read over WebSocket + cached reads; `ssh` kinds open no session at all. */
export type KindGet<F extends ListFlags, I extends { readonly id?: string | undefined }> =
  | (KindGetBase<F, I, GetEnv> & { readonly ssh?: false })
  | (KindGetBase<F, I, ApplyEnv> & { readonly ssh: true });

/** What apply input the kind takes. */
type WriteInput<I = unknown> =
  | { readonly type: 'file'; readonly example: string }
  | { readonly type: 'source'; parse(bytes: Buffer): I }
  | {
      readonly type: 'dir';
      /** Resolves the --dir path into the value prepare() gets; undefined when the path is absent. */
      read(path: string): Promise<I | undefined>;
    };

/**
 * The kind's write side: `hactl apply` and the sync engines drive it.
 * Form is the canonical file form, Raw the kind-private live state, Payload the
 * `Desired.write` payload and Input what `write.input.read` produces.
 */
interface KindWrite<Form = unknown, Raw = unknown, Payload = unknown, Input = unknown> {
  /** Stable sync inventory order, independent of dependency order on push. */
  readonly order: number;
  /** Extra capability-table note, e.g. an orphan-only delete. */
  readonly note?: string;
  readonly deleteHelp?: string;
  readonly exampleId: string;
  readonly help: string;
  readonly input: WriteInput<Input>;
  readonly checksReferences?: boolean;
  readonly canCreate: boolean;
  readonly canDelete: boolean;
  /** The kind reads/writes over the context's SSH route; checked before connecting. */
  readonly usesSsh?: boolean;
  checkId(id: string): void;
  read(env: WriteEnv, id: string): Promise<LiveRead<Form, Raw>>;
  /** The document people get for a form, when it shows more than what is compared and hashed. */
  exported?(form: Form): unknown;
  /** Reads several items in one request, in ID order, where HA offers that. */
  readMany?(env: WriteEnv, ids: readonly string[]): Promise<readonly LiveRead<Form, Raw>[]>;
  /** Turns the parsed input plus the live item into the desired file form and write payload. */
  prepare(
    id: string,
    input: Input,
    live: LiveRead<Form, Raw>,
    rules: Readonly<Record<string, ReferenceRule>>
  ): Promise<Desired<Form, Payload>>;
  /** Kind guards beyond references: collisions, read-only items, delete blocks. */
  check?(
    env: WriteEnv,
    id: string,
    operation: 'create' | 'update' | 'delete',
    live: LiveRead<Form, Raw>,
    desired: Desired<Form, Payload> | undefined
  ): Promise<void>;
  /** Problems HA's own validators report for the desired write payload; only kinds HA can dry-validate. */
  validate?(
    env: WriteEnv,
    id: string,
    desired: Desired<Form, Payload>
  ): Promise<readonly ConfigProblem[]>;
  /**
   * The dry-run `diff` payload plus any top-level preview extras (a delete's
   * `affected`/`removes`/`entry`/`subentries`). Default diffs file forms path-wise.
   */
  diff?(
    env: WriteEnv,
    id: string,
    live: LiveRead<Form, Raw>,
    desired: Desired<Form, Payload> | undefined
  ): Promise<{ diff: unknown } & Record<string, unknown>>;
  write(
    env: WriteEnv,
    id: string,
    desired: Desired<Form, Payload> | undefined,
    live: LiveRead<Form, Raw>
  ): Promise<WriteResult>;
}

/** The KindWrite callbacks, for helpers that build the write spec of one kind. */
export type WriteMethods<Form = unknown, Raw = unknown, Payload = unknown, Input = unknown> = Omit<
  KindWrite<Form, Raw, Payload, Input>,
  'order' | 'note' | 'exampleId' | 'help' | 'input' | 'usesSsh'
>;

/** A live item that pull could start managing. */
interface InventoryItem {
  readonly id: string;
  readonly stableId?: string;
  /** Managed fields a user has set, for kinds whose items exist without anyone configuring them. */
  readonly fields?: readonly string[];
  verify?(): Promise<boolean>;
}

/** The kind's sync side: folder layout, ordering and the lock/provides hooks. */
interface KindSyncBase {
  localReferences?(body: Record<string, unknown>): readonly Reference[];
  deployedReferences?(
    env: GetEnv
  ): Promise<readonly { id: string; refs: readonly Reference[] }[] | 'unsupported_integration'>;
  readonly deferredCheck?: string;
  inventory(env: GetEnv): Promise<readonly InventoryItem[]>;
  readonly representation: string;
  /** Folder under the workspace root that holds this kind's items. */
  readonly folder: string;
  /** Write rank: creates/updates ascending, deletes descending. */
  readonly order: number;
  /** The id placeholder in help paths, e.g. '<domain>.<id>'; defaults to '<id>'. */
  readonly item?: string;
  /** The lock hash of a present live read; defaults to configHash(live.form). */
  lockHash?(live: PresentLive): string;
  provides?(id: string, read: HaReader): readonly Identity[] | Promise<readonly Identity[]>;
  /** Follows renames made in HA: the internal id pins the item across entity-id changes. */
  readonly tracking?: {
    /** The internal id of a present live read, recorded in the lock entry. */
    stableId(live: PresentLive): string;
    /** The current file-form id of the item carrying `stableId`, or none. */
    currentId(env: WriteEnv, stableId: string): Promise<string | undefined>;
  };
  /** Sync never deletes the kind; a locked id without a file is config_error, not a delete. */
  readonly keep?: true;
  /** A possible registration can defer a check, never satisfy it. */
  mayRegister?(id: string, target: Identity): boolean;
  /** An unlocked file for an absent item may be planned pending when another op creates it. */
  readonly awaitsEntities?: true;
  /** Hint appended to a targeted pull's not_found. */
  readonly notFoundHint?: string;
}

/** File kinds sync through the engine's YAML pull and cannot declare their own. */
export interface FileSync extends KindSyncBase {
  readonly pull?: never;
  /** Sync-only input rules before `write.prepare`; throws ConfigError. */
  fileInput?(input: Record<string, unknown>, path: string): Record<string, unknown>;
  /** The text pull writes after `# hactl: ` on the file's first line; undefined means none. */
  header?(live: PresentLive): string | undefined;
}

/** A dir kind pulls its own remote tree. */
interface DirSync extends KindSyncBase {
  localHash(path: string): Promise<string | undefined>;
  readonly fileInput?: never;
  pull(
    env: GetEnv,
    dir: string,
    id: string,
    hash: string,
    check: () => Promise<void>
  ): Promise<void>;
}

export type KindSync = FileSync | DirSync;

/** The kind as a reference target in configs. */
interface KindReference {
  template?(source: string): {
    matches: { id: string; form: string; offset: number }[];
    unresolved: number[];
  };
  /** Config keys whose values are IDs of this kind, e.g. entity_id or action/service. */
  readonly keys: readonly string[];
  /** Rejects values that only look like this kind's ID (all/none entities, malformed services). */
  accepts?(id: string): boolean;
  /** The live IDs. */
  ids(env: HaEnv): Promise<ReadonlySet<string>>;
}

/** One `hactl search` hit source; the engine scores and filters. */
export interface SearchItem extends SearchFields {
  verify?(): Promise<boolean>;
  readonly state?: string | undefined;
  readonly area?: string | undefined;
}

export interface DocumentSource extends SearchFields {
  load(): Promise<unknown>;
}

interface Documents {
  readonly bodyKey?: string;
  list(env: GetEnv): Promise<readonly DocumentSource[]>;
  references(body: unknown, rules: Readonly<Record<string, ReferenceRule>>): readonly Reference[];
}

/** The kind as a `hactl related` target. */
type KindRelated = { readonly itemType?: string } & (
  | { ids(env: HaEnv): Promise<ReadonlySet<string>> }
  | { identities(env: HaEnv): Promise<readonly { id?: string | undefined; entity: string }[]> }
);

type WriteFor<T extends WriteInput['type']> = KindWrite & {
  readonly input: Extract<WriteInput, { type: T }>;
};

type DeleteOnly = Omit<KindWrite, 'input' | 'prepare' | 'help'> & {
  readonly input: { readonly type: 'none' };
  readonly canCreate: false;
  readonly canDelete: true;
  readonly deleteHelp: string;
};

/**
 * `sync` only exists alongside `write`, and a `dir` input kind that syncs must
 * carry `sync.pull` — both enforced by this union, not at runtime.
 */
type WriteSection =
  | { readonly write: DeleteOnly; readonly sync?: never }
  | { readonly write: WriteFor<'dir'>; readonly sync?: DirSync }
  | { readonly write: WriteFor<'file' | 'source'>; readonly sync?: FileSync }
  | { readonly write?: undefined; readonly sync?: undefined };

export type Identity = Pick<Reference, 'kind' | 'id'>;

interface KindInfo {
  readonly canRename?: true;
  removedTargets?(
    id: string,
    read: HaReader,
    diff: unknown
  ):
    | { targets: Identity[]; complete: boolean }
    | Promise<{ targets: Identity[]; complete: boolean }>;
  readonly singleton?: { readonly id: string; readonly path: string };
  /** Singular: apply kind, sync lock kind, capability-table row. */
  readonly name: string;
  /** Capability-table note: a constraint the columns don't already show. */
  readonly brief?: string;
  readonly reference?: KindReference;
  readonly documents?: Documents;
  readonly sourceDocuments?: {
    potentialProviders(body: unknown): { kind: string; id: string }[];
    inspect(bytes: Buffer): EvidenceDocument;
    references: Documents['references'];
    list(
      env: GetEnv
    ): Promise<readonly { id: string; file: string; load(): Promise<Buffer> }[] | string>;
  };
  search?(env: GetEnv): Promise<readonly SearchItem[]>;
  readonly explicitSearch?: true;
  readonly related?: KindRelated;
}

export type KindDefinition<
  F extends ListFlags,
  I extends { readonly id?: string | undefined }
> = KindInfo & WriteSection & { readonly get: KindGet<F, I> };

type ReaderVisitor<R> = <F extends ListFlags, I extends { readonly id?: string | undefined }>(
  get: KindGet<F, I>
) => R;
export interface Kind extends KindInfo {
  readonly get: { readonly idBrief: string };
  withReader<R>(visit: ReaderVisitor<R>): R;
  readonly write?: KindWrite | DeleteOnly | undefined;
  readonly sync?: KindSync | undefined;
}

/** A kind with a write spec; what apply and sync operate on. */
export type Writable = Kind & { readonly write: KindWrite | DeleteOnly };
export type Applicable = Kind & { readonly write: KindWrite };

export function canApply<K extends Kind>(kind: K): kind is K & Applicable {
  return kind.write !== undefined && 'prepare' in kind.write;
}

export function defineKind<
  F extends ListFlags,
  I extends { readonly id?: string | undefined },
  const D extends { name: string }
>(definition: KindDefinition<F, I> & D) {
  // Spreading the intersection would give read-only kinds the union's write variants.
  const details: D = definition;
  return {
    ...details,
    withReader<R>(visit: ReaderVisitor<R>) {
      return visit(definition.get);
    }
  };
}
