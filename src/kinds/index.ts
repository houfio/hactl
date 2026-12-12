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
export const kinds: readonly Kind[] = [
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
];

const writable = kinds.filter((kind): kind is Writable => kind.write !== undefined);
const byApplyOrder = [...writable].sort((a, b) => a.write.order - b.write.order);

export const applyKinds = byApplyOrder.map((kind) => kind.name);
export type ApplyKind = (typeof applyKinds)[number];

export const writableKinds = Object.fromEntries(
  writable.map((kind) => [kind.name, kind])
) as Record<ApplyKind, Writable>;

export const isApplyKind = (kind: string): kind is ApplyKind => applyKinds.includes(kind);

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

const syncable = byApplyOrder.filter((kind): kind is Syncable => kind.sync !== undefined);
const bySyncOrder = [...syncable].sort((a, b) => a.sync.order - b.sync.order);

/** Lock order follows the apply kind order. */
export const syncKinds = syncable.map((kind) => kind.name);
export type SyncKind = (typeof syncKinds)[number];

export const isSyncKind = (kind: string): kind is SyncKind => syncKinds.includes(kind);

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

const yesNo = (value: boolean) => (value ? 'yes' : 'no');

/** The capability table printed by `hactl get --help` and `hactl apply --help`. */
export function capabilityTable(): string {
  const rows = kinds.map((kind) => [
    kind.name,
    'yes',
    yesNo(kind.write?.canCreate === true),
    yesNo(kind.write !== undefined && kind.write.input.type !== 'none'),
    yesNo(kind.write?.canDelete === true),
    [kind.brief, kind.write?.usesSsh === true ? 'needs SSH' : '', kind.write?.note ?? '']
      .filter(Boolean)
      .join('; ')
  ]);
  const header = ['Kind', 'Get', 'Create', 'Update', 'Delete', 'Notes'];
  const widths = header.map((_, column) =>
    Math.max(header[column]!.length, ...rows.map((row) => row[column]!.length))
  );
  const line = (cells: readonly string[]) =>
    cells
      .map((cell, column) => cell.padEnd(widths[column]!))
      .join('  ')
      .trimEnd();
  return [line(header), ...rows.map(line)].join('\n');
}

/** The `hactl apply --help` kinds table; consecutive kinds with equal help share a row. */
export function applyKindsTable(): string {
  const rows: { names: string; help: string }[] = [];
  for (const kind of byApplyOrder) {
    const last = rows[rows.length - 1];
    if (last !== undefined && last.help === kind.write.help) {
      last.names += `, ${kind.name}`;
    } else {
      rows.push({ names: kind.name, help: kind.write.help });
    }
  }
  return rows
    .map(({ names, help }) =>
      help
        .split('\n')
        .map((text, index) =>
          // Shared rows keep at least three spaces before the description column.
          index === 0
            ? `  ${names.padEnd(Math.max(26, names.length + 3))}${text}`
            : `${' '.repeat(28)}${text}`
        )
        .join('\n')
    )
    .join('\n');
}
