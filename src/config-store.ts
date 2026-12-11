import { isDeepStrictEqual } from 'node:util';
import type { ActiveContext } from './active.ts';
import { AdminRequiredError, HaError, UnauthorizedError } from './errors.ts';
import { getConfig, getJson } from './ha.ts';
import { isObject, sha256 } from './util.ts';

const strings = (value: unknown): string[] =>
  [value].flat().filter((item): item is string => typeof item === 'string');

export const configKinds = ['automation', 'script', 'scene'] as const;
export type ConfigKind = (typeof configKinds)[number];

export const isConfigKind = (kind: string): kind is ConfigKind =>
  (configKinds as readonly string[]).includes(kind);

/** Where an entity of `kind` carries its editor config id: the `id` attribute, except scripts use the object id. */
export function entityConfigId(
  kind: ConfigKind,
  entityId: string,
  attributes: Readonly<Record<string, unknown>>
): string | undefined {
  if (kind === 'script') {
    return entityId.split('.')[1];
  }
  return typeof attributes['id'] === 'string' ? attributes['id'] : undefined;
}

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

const sectionKeys: Readonly<Record<string, string>> = {
  trigger: 'triggers',
  condition: 'conditions',
  action: 'actions'
};

// Service steps under these keys are payload, not calls: HA leaves "service" alone there.
const serviceRenameSkips = new Set([
  'data',
  'data_template',
  'target',
  'variables',
  'event_data',
  'fields'
]);

/** HA 2026.12 stores a posted `service:` step key as `action:`, recursively. */
const renameService = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(renameService);
  }
  if (!isObject(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key === 'service' && !Object.hasOwn(value, 'action') ? 'action' : key,
      serviceRenameSkips.has(key) ? item : renameService(item)
    ])
  );
};

/**
 * Verified on HA 2026.12: a posted automation is stored with a top-level "id" and its
 * singular trigger/condition/action keys renamed to plural; a scene gains "id" too.
 * Automations and scripts have every step's `service` key renamed to `action`,
 * recursively, except inside the keys in serviceRenameSkips. Shaping both sides
 * alike makes a read-back comparable to the submitted body.
 */
const shaped = (kind: ConfigKind, config: unknown): unknown => {
  if (!isObject(config)) {
    return config;
  }
  const renamed: Record<string, unknown> =
    kind === 'automation' || kind === 'script'
      ? (renameService(config) as Record<string, unknown>)
      : config;
  if (kind !== 'automation') {
    return renamed;
  }
  return Object.fromEntries(
    Object.entries(renamed).map(([key, value]) => {
      const plural = Object.hasOwn(sectionKeys, key) ? sectionKeys[key] : undefined;
      return [plural === undefined || Object.hasOwn(renamed, plural) ? key : plural, value];
    })
  );
};

export function comparableConfigs(
  kind: ConfigKind,
  saved: unknown,
  submitted: unknown
): readonly [unknown, unknown] {
  if (
    kind !== 'script' &&
    isObject(saved) &&
    isObject(submitted) &&
    Object.hasOwn(saved, 'id') &&
    !Object.hasOwn(submitted, 'id')
  ) {
    const withoutAddedId = { ...saved };
    delete withoutAddedId['id'];
    saved = withoutAddedId;
  }
  return [shaped(kind, saved), shaped(kind, submitted)];
}

export function sameConfig(kind: ConfigKind, saved: unknown, submitted: unknown): boolean {
  const [before, after] = comparableConfigs(kind, saved, submitted);
  return JSON.stringify(canonicalize(before)) === JSON.stringify(canonicalize(after));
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

const configApiPath = (kind: ConfigKind, id: string): string =>
  `/api/config/${kind}/config/${encodeURIComponent(id)}`;

const editorHint = 'Check that the config is editor-managed, not defined in YAML.';

async function configRequest(
  fetchFn: typeof fetch,
  active: ActiveContext,
  kind: ConfigKind,
  id: string,
  request: Parameters<typeof getJson>[3]
): Promise<unknown> {
  try {
    return await getJson(fetchFn, active, configApiPath(kind, id), request);
  } catch (error) {
    if (
      (request?.method ?? 'GET') !== 'GET' &&
      error instanceof HaError &&
      / returned HTTP (404|405)$/.test(error.message)
    ) {
      throw new HaError(error.message, editorHint);
    }
    if (error instanceof UnauthorizedError) {
      await getConfig(fetchFn, active);
      throw new AdminRequiredError(
        'Home Assistant refused the config request: it needs an admin token',
        active.source === 'env'
          ? 'Set HACTL_TOKEN to a long-lived access token from a Home Assistant administrator.'
          : `Store an admin token with \`hactl ctx token-set ${active.context.name}\`.`
      );
    }
    throw error;
  }
}

/** `null` when no editor-managed config with this id exists. */
export function fetchConfig(
  fetchFn: typeof fetch,
  active: ActiveContext,
  kind: ConfigKind,
  id: string
): Promise<unknown | null> {
  return configRequest(fetchFn, active, kind, id, { onNotFound: () => null });
}

function writeConfig(
  fetchFn: typeof fetch,
  active: ActiveContext,
  kind: ConfigKind,
  id: string,
  body: unknown
): Promise<unknown> {
  return configRequest(fetchFn, active, kind, id, { method: 'POST', body });
}

function deleteConfig(
  fetchFn: typeof fetch,
  active: ActiveContext,
  kind: ConfigKind,
  id: string
): Promise<unknown> {
  return configRequest(fetchFn, active, kind, id, { method: 'DELETE' });
}

export async function persistEditorConfig<T>(
  fetchFn: typeof fetch,
  active: ActiveContext,
  kind: ConfigKind,
  id: string,
  change: { readonly body: unknown } | { readonly delete: true },
  readBack: () => Promise<T>
): Promise<T> {
  if ('delete' in change) await deleteConfig(fetchFn, active, kind, id);
  else await writeConfig(fetchFn, active, kind, id, change.body);
  return readBack();
}
