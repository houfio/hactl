import { buildCommand, type Command, type FlagParametersForType } from '@stricli/core';
import type {
  ApplyEnv,
  ConfigProblem,
  Desired,
  LiveRead,
  PresentLive,
  WriteResult
} from '../apply/types.ts';
import { printJson, type HactlContext } from '../cli/context.ts';
import { checkListFlags, findById, listFlags, pick, type ListFlags } from '../core/list.ts';
import { withHa, type HaReader } from '../ha/http.ts';
import type { HaSession } from '../ha/websocket.ts';
import { resolveActiveContext } from '../local/active.ts';

/** The env write specs run in: apply and sync always open a session. */
export interface WriteEnv extends ApplyEnv {
  readonly session: HaSession;
}

/** The env `get` hooks run in: WriteEnv plus the session's cached reads. */
export interface GetEnv extends WriteEnv {
  readonly read: HaReader;
}

/** The session an engine opened plus its cached reads. */
export interface HaEnv {
  readonly session: HaSession;
  readonly read: HaReader;
}

/** The env `get` hooks run in for `ssh` kinds: no WebSocket session is opened. */
export type SshGetEnv = ApplyEnv;

/** The declarative `hactl get <plural>` spec; `defineKind` builds the stricli command. */
export interface KindGetBase<
  F extends ListFlags,
  I extends { readonly id?: string | undefined },
  E
> {
  /** First line of help; the stricli brief. */
  readonly brief: string;
  /** The rest of fullDescription, verbatim. */
  readonly help: string;
  /** Positional id brief, e.g. 'Device ID'. */
  readonly idBrief: string;
  /** Positional id placeholder; defaults to 'id'. */
  readonly idPlaceholder?: string;
  /** The noun in `not_found` errors; defaults to the kind name. */
  readonly itemLabel?: string;
  /** Extra stricli flags; the engine adds --limit and --count. */
  readonly flags?: FlagParametersForType<Omit<F, keyof ListFlags>, HactlContext>;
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
  | (KindGetBase<F, I, SshGetEnv> & { readonly ssh: true });

/** What apply input the kind takes; 'none' kinds accept only --delete. */
export type WriteInput<I = unknown> =
  | { readonly type: 'file' }
  | {
      readonly type: 'dir';
      /** Resolves the --dir path into the value prepare() gets; undefined when the path is absent. */
      read(path: string): Promise<I | undefined>;
    }
  | { readonly type: 'none' };

/**
 * The kind's write side: `hactl apply` and the sync engines drive it.
 * Form is the canonical file form, Raw the kind-private live state, Payload the
 * `Desired.write` payload and Input what `write.input.read` produces.
 */
export interface KindWrite<Form = unknown, Raw = unknown, Payload = unknown, Input = unknown> {
  /** Position in `hactl apply`'s kind list and the capability table. */
  readonly order: number;
  /** Extra capability-table note, e.g. an orphan-only delete. */
  readonly note?: string;
  /** This kind's row text in the `hactl apply --help` kinds table; equal texts merge rows. */
  readonly help: string;
  readonly input: WriteInput<Input>;
  readonly canCreate: boolean;
  readonly canDelete: boolean;
  /** The kind reads/writes over the context's SSH route; checked before connecting. */
  readonly usesSsh?: boolean;
  checkId(id: string): void;
  read(env: WriteEnv, id: string): Promise<LiveRead<Form, Raw>>;
  /** Turns the parsed input plus the live item into the desired file form and write payload. */
  prepare(
    env: WriteEnv,
    id: string,
    input: Input,
    live: LiveRead<Form, Raw>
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
  'order' | 'note' | 'help' | 'input' | 'usesSsh'
>;

/** One pulled item's outcome, reported back to the sync engine. */
export type PullOutcome =
  | { readonly result: 'pull'; readonly hash: string }
  | { readonly result: 'gone'; readonly safe: boolean }
  | { readonly result: 'skip' };

/** The kind's sync side: folder layout, ordering and the lock/provides hooks. */
interface KindSyncBase {
  /** Folder under the workspace root that holds this kind's items. */
  readonly folder: string;
  /** Write rank: creates/updates ascending, deletes descending. */
  readonly order: number;
  /** The id placeholder in help paths, e.g. '<domain>.<id>'; defaults to '<id>'. */
  readonly item?: string;
  /** The lock hash of a present live read; defaults to configHash(live.form). */
  lockHash?(live: PresentLive): string;
  /** References a created item makes resolvable, e.g. helper → its entity id. */
  provides?(id: string): readonly { readonly kind: string; readonly id: string }[];
  /** Follows renames made in HA: the internal id pins the item across entity-id changes. */
  readonly tracking?: {
    /** The internal id of a present live read, recorded in the lock entry. */
    stableId(live: PresentLive): string;
    /** The current file-form id of the item carrying `stableId`, or none. */
    currentId(env: WriteEnv, stableId: string): Promise<string | undefined>;
  };
  /** Sync never deletes the kind; a locked id without a file is config_error, not a delete. */
  readonly keep?: true;
  /** A create of this kind registers entities other ops may wait on (pending). */
  readonly createsEntities?: true;
  /** An unlocked file for an absent item may be planned pending when another op creates it. */
  readonly awaitsEntities?: true;
  /** Hint appended to a targeted pull's not_found. */
  readonly notFoundHint?: string;
}

/** File kinds sync through the engine's YAML pull and cannot declare their own. */
export interface FileSync extends KindSyncBase {
  readonly pull?: never;
  /** Sync-only input rules before `write.prepare` (whole-record fills); throws ConfigError. */
  fileInput?(input: Record<string, unknown>, path: string): Record<string, unknown>;
  /** The text pull writes after `# hactl: ` on the file's first line; undefined means none. */
  header?(live: PresentLive): string | undefined;
}

/** A dir kind pulls its own remote tree. */
export interface DirSync extends KindSyncBase {
  readonly fileInput?: never;
  /** `locked` is the stored lock hash, `force` overrides the local-edit check. */
  pull(
    env: GetEnv,
    dir: string,
    id: string,
    locked: string | undefined,
    force: boolean
  ): Promise<PullOutcome>;
}

export type KindSync = FileSync | DirSync;

/** The kind as a reference target in configs. */
export interface KindReference {
  /** Config keys whose values are IDs of this kind, e.g. entity_id or action/service. */
  readonly keys: readonly string[];
  /** Rejects values that only look like this kind's ID (all/none entities, malformed services). */
  accepts?(id: string): boolean;
  /** The live IDs. */
  ids(env: HaEnv): Promise<ReadonlySet<string>>;
}

/** One `hactl search` hit source; the engine scores and filters. */
export interface SearchItem {
  readonly id: string;
  readonly name?: string | undefined;
  readonly state?: string | undefined;
  readonly area?: string | undefined;
  /** Extra match texts: aliases, description, area id/name. */
  readonly texts: readonly (string | undefined)[];
}

/** The kind as a `hactl related` target. */
export interface KindRelated {
  /** HA's search/related item_type; defaults to the kind name. */
  readonly itemType?: string;
  /** ID shape check, e.g. an entity ID in the kind's domain. */
  checkId?(id: string): void;
  /** The live IDs, for the not_found check. */
  ids(env: HaEnv): Promise<ReadonlySet<string>>;
}

type DirWrite = KindWrite & {
  readonly input: {
    readonly type: 'dir';
    read(path: string): Promise<unknown>;
  };
};

type FileWrite = KindWrite & {
  readonly input: { readonly type: 'file' } | { readonly type: 'none' };
};

/**
 * `sync` only exists alongside `write`, and a `dir` input kind that syncs must
 * carry `sync.pull` — both enforced by this union, not at runtime.
 */
type WriteSection =
  | { readonly write: DirWrite; readonly sync: DirSync }
  | { readonly write: DirWrite; readonly sync?: undefined }
  | { readonly write: FileWrite; readonly sync?: FileSync }
  | { readonly write?: undefined; readonly sync?: undefined };

/** What a kind declares; every engine stays kind-agnostic. */
export type KindDefinition<F extends ListFlags, I extends { readonly id?: string | undefined }> = {
  /** Singular: apply kind, sync lock kind, capability-table row. */
  readonly name: string;
  /** The `hactl get <plural>` route name. */
  readonly plural: string;
  /** Capability-table note: a constraint the columns don't already show. */
  readonly brief?: string;
  readonly get: KindGet<F, I>;
  readonly reference?: KindReference;
  search?(env: HaEnv): Promise<readonly SearchItem[]>;
  readonly related?: KindRelated;
} & WriteSection;

/** A definition after `defineKind` built its get command; the registry erases per-kind generics. */
export type Kind = {
  readonly name: string;
  readonly plural: string;
  readonly brief?: string | undefined;
  readonly get: { readonly command: Command<HactlContext> };
  readonly write?: KindWrite | undefined;
  readonly sync?: KindSync | undefined;
  readonly reference?: KindReference | undefined;
  search?(env: HaEnv): Promise<readonly SearchItem[]>;
  readonly related?: KindRelated | undefined;
};

/** A kind with a write spec; what apply and sync operate on. */
export type Writable = Kind & { readonly write: KindWrite };

function buildGet<F extends ListFlags, I extends { readonly id?: string | undefined }>(
  name: string,
  get: KindGet<F, I>
): Command<HactlContext> {
  return buildCommand<F, [string | undefined], HactlContext>({
    docs: {
      brief: get.brief,
      fullDescription: `${get.brief}\n\n${get.help}`
    },
    parameters: {
      flags: { ...get.flags, ...listFlags } as FlagParametersForType<F, HactlContext>,
      positional: {
        kind: 'tuple',
        parameters: [
          {
            brief: get.idBrief,
            placeholder: get.idPlaceholder ?? 'id',
            parse: String,
            optional: true
          }
        ]
      }
    },
    async func(this: HactlContext, flags, id) {
      checkListFlags(flags, id);
      get.check?.(flags, id);
      const run = async <E>(env: E, spec: KindGetBase<F, I, E>): Promise<void> => {
        if (id !== undefined && spec.one !== undefined) {
          const value = await spec.one(env, id, flags);
          if (value !== undefined) {
            printJson(this, value);
            return;
          }
        }
        const items = await spec.list(env, flags, id);
        if (id !== undefined) {
          printJson(this, findById(items, id, spec.itemLabel ?? name));
          return;
        }
        if (flags.count === true) {
          printJson(this, { count: items.length });
          return;
        }
        const listed = flags.limit === undefined ? items : items.slice(0, flags.limit);
        const enriched = spec.enrich === undefined ? listed : await spec.enrich(env, listed);
        printJson(
          this,
          enriched.map((item) => pick(item, spec.summary))
        );
      };
      if (get.ssh === true) {
        const active = await resolveActiveContext(this);
        await run({ context: this, active }, get);
        return;
      }
      await withHa(this, async ({ session, active, read }) =>
        run({ context: this, active, session, read }, get)
      );
    }
  });
}

/** Builds a kind: the `get` stricli command from its declarative spec. */
export function defineKind<F extends ListFlags, I extends { readonly id?: string | undefined }>(
  definition: KindDefinition<F, I>
): Kind {
  const command = buildGet(definition.name, definition.get);
  return { ...definition, get: { ...definition.get, command } };
}
