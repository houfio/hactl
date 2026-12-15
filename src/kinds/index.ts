import type { ReferenceRule } from '../apply/store.ts';
import { area } from './area.ts';
import { component } from './component.ts';
import { dashboard } from './dashboard.ts';
import { device } from './device.ts';
import { automation, scene, script } from './editor.ts';
import { entity } from './entity.ts';
import { floor } from './floor.ts';
import { helper } from './helper.ts';
import { integration } from './integration.ts';
import type { Kind, KindSync, Writable } from './kind.ts';
import { label } from './label.ts';
import { repair } from './repair.ts';
import { service } from './service.ts';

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
  component,
  helper
] as const satisfies readonly Kind[];
type Registered = (typeof definitions)[number];
export type ApplyKind = Extract<Registered, { write: object }>['name'];
export type SyncKind = Extract<Registered, { sync: object }>['name'];
export function validateRoutes(entries: readonly Pick<Kind, 'name' | 'plural'>[]) {
  for (const key of ['name', 'plural'] as const) {
    if (new Set(entries.map((k) => k[key])).size !== entries.length)
      throw new Error(`Duplicate kind ${key}`);
  }
}
validateRoutes(definitions);
export const kinds: readonly Kind[] = definitions;
const writable = kinds.filter(
  (kind): kind is Writable & { name: ApplyKind } => kind.write !== undefined
);
export const byApplyOrder = [...writable].sort((a, b) => a.write.order - b.write.order);

export const applyKinds = byApplyOrder.map((kind) => kind.name);

export const writableKinds = Object.fromEntries(
  writable.map((kind) => [kind.name, kind])
) as Record<ApplyKind, Writable>;

export const isApplyKind = (kind: string): kind is ApplyKind =>
  applyKinds.some((name) => name === kind);

/** The writable kind of a validated `ApplyKind` name; throws on an unknown one. */
export function writableKind(name: ApplyKind): Writable {
  const kind = writableKinds[name];
  if (kind === undefined) {
    throw new Error(`unknown writable kind "${name}"`);
  }
  return kind;
}

/** A kind that syncs: writable with a `sync` spec. */
export type Syncable = Writable & { readonly sync: KindSync };

const syncable = byApplyOrder.filter(
  (kind): kind is Syncable & { name: SyncKind } => kind.sync !== undefined
);
const bySyncOrder = [...syncable].sort((a, b) => a.sync.order - b.sync.order);

/** Lock order follows the apply kind order. */
export const syncKinds = syncable.map((kind) => kind.name);

export const isSyncKind = (kind: string): kind is SyncKind =>
  syncKinds.some((name) => name === kind);

const syncableKinds = Object.fromEntries(syncable.map((kind) => [kind.name, kind])) as Record<
  SyncKind,
  Syncable
>;

/** The syncable kind of a validated `SyncKind` name; throws on an unknown one. */
export function syncKind(name: SyncKind): Syncable {
  const kind = syncableKinds[name];
  if (kind === undefined) {
    throw new Error(`unknown sync kind "${name}"`);
  }
  return kind;
}

/** Creates and updates run in this order, deletes in reverse. */
export const syncWriteOrder = bySyncOrder.map((kind) => kind.name) as readonly SyncKind[];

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

export const relatedKinds = kinds.filter(
  (kind): kind is Kind & { readonly related: NonNullable<Kind['related']> } =>
    kind.related !== undefined
);
export const relatedKindNames = relatedKinds.map((kind) => kind.name);
