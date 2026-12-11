import { isDeepStrictEqual } from 'node:util';
import { compact } from '../cli/util.ts';
import { isObject, sha256, strings } from '../cli/util.ts';

export const configKinds = ['automation', 'script', 'scene'] as const;
export type ConfigKind = (typeof configKinds)[number];

export const isConfigKind = (kind: string): kind is ConfigKind =>
  (configKinds as readonly string[]).includes(kind);

const canonicalize = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonicalize)
    : isObject(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonicalize(value[key])])
        )
      : value;

/** SHA-256 hex of the config's canonical JSON: recursively sorted keys, so order never matters. */
export function configHash(config: unknown): string {
  return sha256(JSON.stringify(canonicalize(config)));
}

export interface Reference {
  readonly path: string;
  readonly kind: 'entity' | 'area' | 'device' | 'floor' | 'label' | 'service';
  readonly id: string;
}

const referenceKeys: Readonly<Record<string, Reference['kind']>> = {
  entity_id: 'entity',
  area_id: 'area',
  device_id: 'device',
  floor_id: 'floor',
  label_id: 'label',
  action: 'service',
  service: 'service'
};

const template = /\{\{|\{%/;
const serviceShape = /^[a-z0-9_]+\.[a-z0-9_]+$/;

const collectReferences = (
  config: unknown,
  keys: Readonly<Record<string, Reference['kind']>>,
  path: string
): Reference[] => {
  const refs: Reference[] = [];
  const walk = (value: unknown, at: string): void => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${at}[${index}]`));
      return;
    }
    if (!isObject(value)) {
      return;
    }
    for (const [key, item] of Object.entries(value)) {
      const here = at === '' ? key : `${at}.${key}`;
      const kind = keys[key];
      if (kind !== undefined) {
        for (const id of strings(item)) {
          if (
            !template.test(id) &&
            !(kind === 'entity' && (id === 'all' || id === 'none')) &&
            !(kind === 'service' && !serviceShape.test(id))
          ) {
            refs.push({ path: here, kind, id });
          }
        }
      }
      walk(item, here);
    }
  };
  walk(config, path);
  return refs;
};

/** Every literal reference in a config; Jinja templates and HA's `all`/`none` entity_id keywords are skipped. */
export function referencesOf(config: unknown, path = ''): Reference[] {
  return collectReferences(config, referenceKeys, path);
}

/** Cards name entities in `entity`/`entities` too; in automations `entity` is arbitrary event data. */
export function referencesOfDashboard(config: unknown, path = ''): Reference[] {
  return collectReferences(
    config,
    { ...referenceKeys, entity: 'entity', entities: 'entity' },
    path
  );
}

interface DiffEntry {
  readonly path: string;
  readonly before?: unknown;
  readonly after?: unknown;
}

/** Paths of added, removed and changed values between two configs. */
export function configDiff(
  before: unknown,
  after: unknown,
  project?: (value: unknown) => unknown
): DiffEntry[] {
  const walk = (
    previous: unknown,
    next: unknown,
    shownPrevious: unknown,
    shownNext: unknown,
    path: string
  ): DiffEntry[] => {
    if (isDeepStrictEqual(previous, next)) {
      return [];
    }
    if (isObject(shownPrevious) && isObject(shownNext) && isObject(previous) && isObject(next)) {
      return [...new Set([...Object.keys(shownPrevious), ...Object.keys(shownNext)])].flatMap(
        (key) =>
          walk(
            previous[key],
            next[key],
            shownPrevious[key],
            shownNext[key],
            path === '' ? key : `${path}.${key}`
          )
      );
    }
    if (
      Array.isArray(shownPrevious) &&
      Array.isArray(shownNext) &&
      Array.isArray(previous) &&
      Array.isArray(next)
    ) {
      return Array.from({ length: Math.max(shownPrevious.length, shownNext.length) }, (_, index) =>
        walk(
          previous[index],
          next[index],
          shownPrevious[index],
          shownNext[index],
          `${path}[${index}]`
        )
      ).flat();
    }
    return [
      {
        path,
        ...(shownPrevious === undefined ? {} : { before: shownPrevious }),
        ...(shownNext === undefined ? {} : { after: shownNext })
      }
    ];
  };
  return walk(
    before,
    after,
    project === undefined ? before : project(before),
    project === undefined ? after : project(after),
    ''
  );
}

/** File-form differences with `live`/`local` values, used by the default diff and verify. */
export function formDiff(
  liveForm: unknown,
  desiredForm: unknown
): { path: string; live?: unknown; local?: unknown }[] {
  return configDiff(liveForm, desiredForm).map((entry) =>
    compact({ path: entry.path, live: entry.before, local: entry.after })
  );
}
