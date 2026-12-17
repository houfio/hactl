import type { ConnectionEnv } from '../ha/http.ts';
import type { SshRunner } from '../ha/ssh.ts';
import type { HaSession } from '../ha/websocket.ts';
import type { ActiveContext } from '../local/active.ts';
import type { Reference } from './store.ts';

export type ResourceEnv = ConnectionEnv & ApplyEnv['context'];
/** Everything a kind's write methods need besides their own arguments. */
export interface ApplyEnv {
  readonly context: {
    readonly ssh: SshRunner;
    readonly fetch: typeof fetch;
    readonly now: () => Temporal.Instant;
  };
  readonly active: ActiveContext;
  /** Always open for apply and sync; `get` may leave it unset for kinds that don't need it. */
  readonly session?: HaSession | undefined;
}

export type LiveRead<F = unknown, R = unknown> =
  | { readonly absent: true }
  | {
      readonly absent: false;
      /** The item in file form: what `--file` describes, canonical for hashing. */
      readonly form: F;
      readonly hash: string;
      /** Set when the item exists but hactl cannot write it (YAML-defined). */
      readonly readOnly?: string | undefined;
      /** Kind-private live state carried to check/diff/write. */
      readonly raw: R;
    };

/** The LiveRead of an existing item: form, hash and raw are all set. */
export type PresentLive<F = unknown, R = unknown> = Extract<
  LiveRead<F, R>,
  { readonly absent: false }
>;

export interface Desired<F = unknown, W = unknown> {
  /** Canonical file form of the item after the write. */
  readonly form: F;
  /** Kind-private write payload (merged params, file bytes, ...). */
  readonly write: W;
  /** Literal references the desired form makes; the flow checks them live. */
  readonly refs: readonly Reference[];
  /** Set when the write has work an equal file form hides (entity rename). */
  readonly changed?: boolean;
  /** Extra fields merged into the dry-run preview (`entityId`, ...). */
  readonly preview?: Readonly<Record<string, unknown>> | undefined;
}

/** One problem HA's validator reports for a config block; `path` uses file path syntax. */
export interface ConfigProblem {
  readonly path: string;
  readonly message: string;
}

export interface WriteResult {
  /** The id the write actually produced, when HA assigns it (name-derived creates). */
  readonly id?: string;
  /** Extra fields merged into the result, such as `restartRequired`. */
  readonly extras?: Readonly<Record<string, unknown>>;
  /** The read-back the write already made; skips the verify read. */
  readonly back?: LiveRead;
}
