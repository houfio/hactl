import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { type } from 'arktype';
import { baseUrl, type ContextDefinition } from './contexts.ts';

const item = type({ id: 'string', '[string]': 'unknown' });

const sections = ['entities', 'devices', 'areas', 'floors', 'labels'] as const;
type Section = (typeof sections)[number];

const snapshotScope = type({
  'domain?': 'string',
  'area?': 'string',
  'floor?': 'string',
  'label?': 'string',
  'all?': 'boolean',
  'attributes?': 'boolean'
});

export const snapshotFile = type({
  schemaVersion: '2',
  capturedAt: 'string',
  targetFingerprint: '/^[0-9a-f]{64}$/',
  scope: snapshotScope,
  entities: item.array(),
  devices: item.array(),
  areas: item.array(),
  floors: item.array(),
  labels: item.array()
});
export type SnapshotFile = typeof snapshotFile.infer;

/** Credential-free provenance: a hash of the context name and normalized URL, not either raw value. */
export function targetFingerprint(context: ContextDefinition): string {
  return createHash('sha256')
    .update(JSON.stringify([context.name, baseUrl(context)]))
    .digest('hex');
}

type Item = SnapshotFile['entities'][number];

interface FieldChange {
  readonly before?: unknown;
  readonly after?: unknown;
}

interface ItemChange {
  readonly id: string;
  readonly changes: Readonly<Record<string, FieldChange>>;
}

interface SectionDiff {
  readonly added?: readonly Item[];
  readonly removed?: readonly Item[];
  readonly changed?: readonly ItemChange[];
}

interface SnapshotDiff {
  readonly changed: true;
  readonly entities?: SectionDiff;
  readonly devices?: SectionDiff;
  readonly areas?: SectionDiff;
  readonly floors?: SectionDiff;
  readonly labels?: SectionDiff;
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `{before}`/`{after}` with the side the item lacks left out, so JSON null stays meaningful. */
const change = (
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
  key: string
): FieldChange => ({
  ...(key in before ? { before: before[key] } : {}),
  ...(key in after ? { after: after[key] } : {})
});

function fieldChanges(before: Item, after: Item): Record<string, FieldChange> | undefined {
  const changes: Record<string, FieldChange> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'id') {
      continue;
    }
    // Attribute-level noise would hide which key moved; other fields compare whole.
    if (key === 'attributes' && (isObject(before[key]) || isObject(after[key]))) {
      const old = isObject(before[key]) ? before[key] : {};
      const next = isObject(after[key]) ? after[key] : {};
      for (const attribute of new Set([...Object.keys(old), ...Object.keys(next)])) {
        if (!isDeepStrictEqual(old[attribute], next[attribute])) {
          changes[`attributes.${attribute}`] = change(old, next, attribute);
        }
      }
      continue;
    }
    if (!(key in before && key in after) || !isDeepStrictEqual(before[key], after[key])) {
      changes[key] = change(before, after, key);
    }
  }
  return Object.keys(changes).length === 0 ? undefined : changes;
}

function diffItems(before: readonly Item[], after: readonly Item[]): SectionDiff | undefined {
  const oldById = new Map(before.map((entry) => [entry.id, entry]));
  const nextById = new Map(after.map((entry) => [entry.id, entry]));
  const added = after.filter((entry) => !oldById.has(entry.id));
  const removed = before.filter((entry) => !nextById.has(entry.id));
  const changed = after.flatMap((entry) => {
    const previous = oldById.get(entry.id);
    const changes = previous === undefined ? undefined : fieldChanges(previous, entry);
    return changes === undefined ? [] : [{ id: entry.id, changes }];
  });
  if (added.length === 0 && removed.length === 0 && changed.length === 0) {
    return undefined;
  }
  return {
    ...(added.length > 0 ? { added } : {}),
    ...(removed.length > 0 ? { removed } : {}),
    ...(changed.length > 0 ? { changed } : {})
  };
}

/** Diffs the five sections of two snapshots; `undefined` when they are identical. */
export function diffSnapshots(before: SnapshotFile, after: SnapshotFile): SnapshotDiff | undefined {
  const result: { changed: true } & Partial<Record<Section, SectionDiff>> = { changed: true };
  for (const section of sections) {
    const diff = diffItems(before[section], after[section]);
    if (diff !== undefined) {
      result[section] = diff;
    }
  }
  return Object.keys(result).length === 1 ? undefined : result;
}
