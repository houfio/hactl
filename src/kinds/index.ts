import type { ActiveContext } from '../active.ts';
import { configKinds, type Reference } from '../config-store.ts';
import type { HactlContext } from '../context.ts';
import type { HaSession } from '../ws.ts';
import { componentAdapter } from './component.ts';
import { dashboardAdapter } from './dashboard.ts';
import { editorAdapter } from './editor.ts';
import { helperAdapter } from './helper.ts';
import { integrationAdapter } from './integration.ts';
import { registryAdapter } from './registry.ts';

/** Everything an adapter needs besides its own arguments. */
export interface ApplyEnv {
  readonly context: HactlContext;
  readonly active: ActiveContext;
  /** Always open for apply and sync; `get` may leave it unset for kinds that don't need it. */
  readonly session?: HaSession | undefined;
}

export type LiveRead =
  | {
      readonly absent: true;
      /** Adapter-private live state carried to check/diff/write. */
      readonly raw?: unknown;
    }
  | {
      readonly absent: false;
      /** The item in file form: what `--file` describes, canonical for hashing. */
      readonly form: unknown;
      readonly hash: string;
      /** Set when the item exists but hactl cannot write it (YAML-defined). */
      readonly readOnly?: string | undefined;
      /** Adapter-private live state carried to check/diff/write. */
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

export interface KindAdapter {
  readonly kind: string;
  /** What input flag the kind takes; 'none' kinds accept only --delete. */
  readonly input: 'file' | 'dir' | 'none';
  /** The kind reads/writes over the context's SSH route; checked before connecting. */
  readonly usesSsh?: true;
  readonly canCreate: boolean;
  readonly canDelete: boolean;
  checkId(id: string): void;
  read(env: ApplyEnv, id: string): Promise<LiveRead>;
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
  /**
   * The dry-run `diff` payload plus any top-level preview extras (a delete's
   * `affected`/`removes`/`entry`/`subentries`). Default diffs file forms path-wise.
   */
  diff?(
    env: ApplyEnv,
    id: string,
    live: LiveRead,
    desired: Desired | undefined
  ): Promise<{ diff: unknown } & Record<string, unknown>>;
  write(
    env: ApplyEnv,
    id: string,
    desired: Desired | undefined,
    live: LiveRead
  ): Promise<WriteResult>;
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
  automation: editorAdapter('automation'),
  script: editorAdapter('script'),
  scene: editorAdapter('scene'),
  helper: helperAdapter,
  dashboard: dashboardAdapter,
  area: registryAdapter('area'),
  floor: registryAdapter('floor'),
  label: registryAdapter('label'),
  entity: registryAdapter('entity'),
  device: registryAdapter('device'),
  integration: integrationAdapter,
  component: componentAdapter
};

export const isApplyKind = (kind: string): kind is ApplyKind =>
  (applyKinds as readonly string[]).includes(kind);
