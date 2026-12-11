import type { Command } from '@stricli/core';
import type { KindAdapter } from '../apply/types.ts';
import type { HactlContext } from '../cli/context.ts';
import { area } from './area.ts';
import { component } from './component.ts';
import { dashboard } from './dashboard.ts';
import { device } from './device.ts';
import { automation, scene, script } from './editor.ts';
import { entity } from './entity.ts';
import { floor } from './floor.ts';
import { helper } from './helper.ts';
import { integration } from './integration.ts';
import { label } from './label.ts';
import { repair } from './repair.ts';
import { service } from './service.ts';

/** One Home Assistant concept: its `get` route plus apply/sync wiring when writable. */
export interface Concept {
  /** Singular: apply kind and sync lock kind. */
  readonly name: string;
  /** The `hactl get <plural>` route name. */
  readonly plural: string;
  /** Capability-table note: a constraint the columns don't already show. */
  readonly brief?: string;
  readonly get: Command<HactlContext>;
  readonly apply?: {
    readonly adapter: KindAdapter;
    /** Position in `hactl apply`'s kind list. */
    readonly order: number;
    /** Extra capability-table note, e.g. an orphan-only delete. */
    readonly note?: string;
  };
  readonly sync?: {
    readonly folder: string;
    readonly file: 'yaml' | 'dir';
    /** Write rank: creates/updates ascending, deletes descending. */
    readonly order: number;
  };
}

/** In `get --help` route order. */
export const concepts: readonly Concept[] = [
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

const writable = concepts.filter(
  (concept): concept is Concept & { apply: NonNullable<Concept['apply']> } =>
    concept.apply !== undefined
);
const byApplyOrder = [...writable].sort((a, b) => a.apply.order - b.apply.order);

export const applyKinds = byApplyOrder.map((concept) => concept.name);
export type ApplyKind = (typeof applyKinds)[number];

export const adapters: Record<string, KindAdapter> = Object.fromEntries(
  writable.map((concept) => [concept.name, concept.apply.adapter])
);

export const isApplyKind = (kind: string): kind is ApplyKind => applyKinds.includes(kind);

const syncable = concepts.filter(
  (concept): concept is Concept & { sync: NonNullable<Concept['sync']> } =>
    concept.sync !== undefined
);
const bySyncOrder = [...syncable].sort((a, b) => a.sync.order - b.sync.order);

/** Lock order follows the apply kind order. */
export const syncKinds = byApplyOrder
  .filter((concept) => concept.sync !== undefined)
  .map((concept) => concept.name);
export type SyncKind = (typeof syncKinds)[number];

export const isSyncKind = (kind: string): kind is SyncKind => syncKinds.includes(kind);

export const syncFolders = Object.fromEntries(
  syncable.map((concept) => [concept.name, concept.sync!.folder])
) as Record<SyncKind, string>;

/** Creates and updates run in this order, deletes in reverse. */
export const syncWriteOrder = bySyncOrder.map((concept) => concept.name) as readonly SyncKind[];

const yesNo = (value: boolean) => (value ? 'yes' : 'no');

/** The capability table printed by `hactl get --help` and `hactl apply --help`. */
export function capabilityTable(): string {
  const rows = concepts.map((concept) => [
    concept.name,
    'yes',
    yesNo(concept.apply?.adapter.canCreate === true),
    yesNo(concept.apply !== undefined && concept.apply.adapter.input !== 'none'),
    yesNo(concept.apply?.adapter.canDelete === true),
    [
      concept.brief,
      concept.apply?.adapter.usesSsh === true ? 'needs SSH' : '',
      concept.apply?.note ?? ''
    ]
      .filter(Boolean)
      .join('; ')
  ]);
  const header = ['Concept', 'Get', 'Create', 'Update', 'Delete', 'Notes'];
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
