import type { ReferenceRule } from '../apply/store.ts';
import { UsageError } from '../core/errors.ts';
import { area } from './area.ts';
import { component } from './component.ts';
import { dashboard } from './dashboard.ts';
import { device } from './device.ts';
import { automation, scene, script } from './editor.ts';
import { energy } from './energy.ts';
import { entity } from './entity.ts';
import { floor } from './floor.ts';
import { helper } from './helper.ts';
import { integration } from './integration.ts';
import { canApply, type Applicable, type Kind, type KindSync, type Writable } from './kind.ts';
import { label } from './label.ts';
import { media } from './media.ts';
import { packageKind } from './package.ts';
import { repair } from './repair.ts';
import { service } from './service.ts';
import { statistic } from './statistic.ts';

/** In `get --help` route order. */
const definitions = [
  entity,
  device,
  area,
  floor,
  label,
  service,
  integration,
  repair,
  automation,
  script,
  scene,
  dashboard,
  statistic,
  energy,
  media,
  component,
  packageKind,
  helper
] as const satisfies readonly Kind[];
type Registered = (typeof definitions)[number];
export type WritableKind = Extract<Registered, { write: object }>['name'];
export type SyncKind = Extract<Registered, { sync: object }>['name'];
export function validateRoutes(entries: readonly Pick<Kind, 'name'>[]) {
  if (new Set(entries.map((entry) => entry.name)).size !== entries.length)
    throw new Error('Duplicate kind name');
}
validateRoutes(definitions);
export const kinds: readonly Kind[] = definitions;
export function targetId(kind: Kind, id: string | undefined): string {
  if (kind.singleton) {
    if (id !== undefined) throw new UsageError(`${kind.name} takes no ID`);
    return kind.singleton.id;
  }
  if (id === undefined) throw new UsageError(`${kind.name} requires an ID`);
  return id;
}
/** Unique IDs in the given order, or the one ID of a singleton. */
export function targetIds(kind: Kind, ids: readonly string[]): string[] {
  const [first, ...rest] = ids;
  return [...new Set([targetId(kind, first), ...rest])];
}
export const writableKinds = kinds.filter(
  (kind): kind is Writable & { name: WritableKind } => kind.write !== undefined
);
export const applicableKinds = writableKinds.filter(canApply);
export const deletableKinds = writableKinds.filter((kind) => kind.write.canDelete);

/** The writable kind of a validated `WritableKind` name; throws on an unknown one. */
export function writableKind(name: WritableKind): Writable {
  const kind = writableKinds.find((item) => item.name === name);
  if (kind === undefined) {
    throw new Error(`unknown writable kind "${name}"`);
  }
  return kind;
}

/** A kind that syncs: writable with a `sync` spec. */
export type Syncable = Applicable & { readonly sync: KindSync };

const syncable = applicableKinds
  .filter((kind): kind is Syncable & { name: SyncKind } => kind.sync !== undefined)
  .toSorted((a, b) => a.write.order - b.write.order);

/** Keep lock order stable even when push dependencies change. */
export const syncKinds = syncable.map((kind) => kind.name);

export const isSyncKind = (kind: string): kind is SyncKind =>
  syncKinds.some((name) => name === kind);

/** The syncable kind of a validated `SyncKind` name; throws on an unknown one. */
export function syncKind(name: SyncKind): Syncable {
  const kind = syncable.find((item) => item.name === name);
  if (kind === undefined) {
    throw new Error(`unknown sync kind "${name}"`);
  }
  return kind;
}

/** Creates and updates run in this order, deletes in reverse. */
export const syncWriteOrder: readonly SyncKind[] = syncable
  .toSorted((a, b) => a.sync.order - b.sync.order)
  .map((kind) => kind.name);

/** Config keys holding an ID of some kind, built from the kinds' `reference.keys`. */
export const referenceRules: Readonly<Record<string, ReferenceRule>> = Object.fromEntries(
  kinds.flatMap((kind) => {
    const { reference } = kind;
    if (reference === undefined) {
      return [];
    }
    const accepts = reference.accepts ?? (() => true);
    return reference.keys.map((key) => [key, { kind: kind.name, accepts }] as const);
  })
);

export const searchKinds = kinds.filter(
  (kind): kind is Kind & Required<Pick<Kind, 'search'>> => kind.search !== undefined
);
export const searchKindNames = searchKinds.map((kind) => kind.name);
export const defaultSearchKinds = searchKinds
  .filter((kind) => !kind.explicitSearch)
  .map((kind) => kind.name);

export const relatedKinds = kinds.filter(
  (kind): kind is Kind & { readonly related: NonNullable<Kind['related']> } =>
    kind.related !== undefined
);
export const relatedKindNames = relatedKinds.map((kind) => kind.name);
