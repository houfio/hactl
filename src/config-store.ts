import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { type } from 'arktype';
import type { ActiveContext } from './active.ts';
import type { HactlContext } from './context.ts';
import { baseUrl, install } from './contexts.ts';
import { AdminRequiredError, HaError, UnauthorizedError } from './errors.ts';
import { getConfig, getJson } from './ha.ts';
import { readJsonFile, writeJsonFile } from './json-file.ts';
import { stateFolder } from './paths.ts';
import { redactData, redactField, redactText } from './redact.ts';
import type { Secret } from './secret.ts';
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
  token?: Secret,
  project?: (value: unknown) => unknown
): DiffEntry[] {
  const walk = (
    previous: unknown,
    next: unknown,
    shownPrevious: unknown,
    shownNext: unknown,
    path: string,
    field?: string
  ): DiffEntry[] => {
    if (isDeepStrictEqual(previous, next)) {
      return [];
    }
    const beforeValue =
      token === undefined || field === undefined
        ? shownPrevious
        : redactField(field, shownPrevious);
    const afterValue =
      token === undefined || field === undefined ? shownNext : redactField(field, shownNext);
    if (isObject(beforeValue) && isObject(afterValue) && isObject(previous) && isObject(next)) {
      return [...new Set([...Object.keys(beforeValue), ...Object.keys(afterValue)])].flatMap(
        (key) =>
          walk(
            previous[key],
            next[key],
            beforeValue[key],
            afterValue[key],
            path === '' ? key : `${path}.${key}`,
            key
          )
      );
    }
    if (
      Array.isArray(beforeValue) &&
      Array.isArray(afterValue) &&
      Array.isArray(previous) &&
      Array.isArray(next)
    ) {
      return Array.from({ length: Math.max(beforeValue.length, afterValue.length) }, (_, index) =>
        walk(
          previous[index],
          next[index],
          beforeValue[index],
          afterValue[index],
          `${path}[${index}]`
        )
      ).flat();
    }
    const present = (value: unknown) =>
      token === undefined
        ? value
        : path === '' && typeof value === 'string'
          ? redactText(value, token)
          : redactData(value, token);
    return [
      {
        path: token === undefined ? path : redactText(path, token),
        ...(beforeValue === undefined ? {} : { before: present(beforeValue) }),
        ...(afterValue === undefined ? {} : { after: present(afterValue) })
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

/** A diff entry that can name local and live list indexes separately. */
export interface ElementDiffEntry {
  readonly path?: string;
  readonly livePath?: string;
  readonly change?: 'inserted' | 'removed' | 'moved';
  readonly before?: unknown;
  readonly after?: unknown;
}

// Keys that say what a list element is; the first present wins, with its value.
const discriminatorKeys = [
  'action',
  'service',
  'type',
  'condition',
  'trigger',
  'platform'
] as const;
const stepKeys = [
  'variables',
  'delay',
  'wait_template',
  'wait_for_trigger',
  'choose',
  'if',
  'repeat',
  'parallel',
  'sequence',
  'event',
  'scene',
  'stop'
] as const;
// Renaming or toggling a step never changes which element it is.
const shapeBlind = new Set(['alias', 'id', 'enabled', 'continue_on_error']);

const elementShape = (value: unknown): string => {
  if (Array.isArray(value)) return 'array';
  if (!isObject(value)) return value === null ? 'null' : typeof value;
  for (const key of discriminatorKeys) {
    if (Object.hasOwn(value, key)) return `${key}=${JSON.stringify(canonicalize(value[key]))}`;
  }
  for (const key of stepKeys) {
    if (Object.hasOwn(value, key)) return `step=${key}`;
  }
  return `keys=${Object.keys(value)
    .filter((key) => !shapeBlind.has(key))
    .sort()
    .join(',')}`;
};

/** Index pairs of a longest common subsequence over equal keys, in order. */
const lcsPairs = (before: readonly string[], after: readonly string[]): [number, number][] => {
  const rows = before.length;
  const cols = after.length;
  const length = Array.from({ length: rows + 1 }, () => new Array<number>(cols + 1).fill(0));
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      length[i]![j] =
        before[i] === after[j]
          ? length[i + 1]![j + 1]! + 1
          : Math.max(length[i + 1]![j]!, length[i]![j + 1]!);
    }
  }
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (before[i] === after[j]) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (length[i + 1]![j]! >= length[i]![j + 1]!) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
};

// Above this many element pairs in a gap the subsequence passes cost too much.
const elementPairCap = 10000;

/**
 * Like {@link configDiff}, but list differences match elements by content: a
 * subsequence of equal elements anchors the unchanged ones, then a shape
 * subsequence pairs the rest inside each gap. Entries carry the local-indexed
 * `path` and, for removed, moved or shifted elements, the live-indexed
 * `livePath`. Beyond 10,000 element pairs a gap falls back to positional
 * pairing. Entries print by local index; a removed element prints just before
 * the element that followed it on the instance, ties broken by live index.
 */
export function configDiffByElement(
  before: unknown,
  after: unknown,
  token?: Secret,
  project?: (value: unknown) => unknown
): ElementDiffEntry[] {
  const shownPath = (path: string) => (token === undefined ? path : redactText(path, token));
  const present = (value: unknown, path: string) =>
    token === undefined
      ? value
      : path === '' && typeof value === 'string'
        ? redactText(value, token)
        : redactData(value, token);

  const listEdits = (
    previous: readonly unknown[],
    next: readonly unknown[],
    shownPrevious: readonly unknown[],
    shownNext: readonly unknown[],
    path: string,
    livePath: string
  ): ElementDiffEntry[] => {
    const beforeCanon = previous.map((item) => JSON.stringify(canonicalize(item)));
    const afterCanon = next.map((item) => JSON.stringify(canonicalize(item)));
    const anchors =
      previous.length * next.length > elementPairCap ? [] : lcsPairs(beforeCanon, afterCanon);
    const pairs: { i: number; j: number; anchor: boolean }[] = anchors.map(([i, j]) => ({
      i,
      j,
      anchor: true
    }));
    let liveFrom = 0;
    let localFrom = 0;
    for (const [i, j] of [...anchors, [previous.length, next.length] as [number, number]]) {
      const liveGap = i - liveFrom;
      const localGap = j - localFrom;
      if (liveGap > 0 && localGap > 0) {
        const inner: [number, number][] =
          liveGap * localGap > elementPairCap
            ? Array.from({ length: Math.min(liveGap, localGap) }, (_, k) => [
                liveFrom + k,
                localFrom + k
              ])
            : lcsPairs(
                previous.slice(liveFrom, i).map(elementShape),
                next.slice(localFrom, j).map(elementShape)
              ).map(([x, y]) => [liveFrom + x, localFrom + y]);
        for (const [x, y] of inner) pairs.push({ i: x, j: y, anchor: false });
      }
      liveFrom = i + 1;
      localFrom = j + 1;
    }
    const matchedLive = new Set(pairs.map((pair) => pair.i));
    const matchedLocal = new Set(pairs.map((pair) => pair.j));
    interface Tagged {
      readonly key: readonly [number, number, number];
      readonly entries: ElementDiffEntry[];
    }
    const tagged: Tagged[] = [];
    const removed: { i: number; canon: string }[] = [];
    const inserted: { j: number; canon: string }[] = [];
    for (const { i, j, anchor } of pairs) {
      if (beforeCanon[i] === afterCanon[j]) {
        if (!anchor && i !== j) {
          tagged.push({
            key: [j, 1, i],
            entries: [
              {
                path: shownPath(`${path}[${j}]`),
                livePath: shownPath(`${livePath}[${i}]`),
                change: 'moved'
              }
            ]
          });
        }
        continue;
      }
      tagged.push({
        key: [j, 1, i],
        entries: walk(
          previous[i],
          next[j],
          shownPrevious[i],
          shownNext[j],
          `${path}[${j}]`,
          `${livePath}[${i}]`
        )
      });
    }
    for (let i = 0; i < previous.length; i++) {
      if (!matchedLive.has(i)) removed.push({ i, canon: beforeCanon[i]! });
    }
    for (let j = 0; j < next.length; j++) {
      if (!matchedLocal.has(j)) inserted.push({ j, canon: afterCanon[j]! });
    }
    const unclaimed = [...inserted];
    const moved: { i: number; j: number }[] = [];
    const rest: typeof removed = [];
    for (const r of removed) {
      const at = unclaimed.findIndex((s) => s.canon === r.canon);
      const s = at < 0 ? undefined : unclaimed.splice(at, 1)[0]!;
      if (s === undefined) {
        rest.push(r);
      } else {
        moved.push({ i: r.i, j: s.j });
        tagged.push({
          key: [s.j, 1, r.i],
          entries: [
            {
              path: shownPath(`${path}[${s.j}]`),
              livePath: shownPath(`${livePath}[${r.i}]`),
              change: 'moved'
            }
          ]
        });
      }
    }
    const spine = [...pairs.map(({ i, j }) => ({ i, j })), ...moved].sort((a, b) => a.i - b.i);
    for (const r of rest) {
      const localSort = spine.find((s) => s.i > r.i)?.j ?? next.length;
      tagged.push({
        key: [localSort, 0, r.i],
        entries: [
          {
            livePath: shownPath(`${livePath}[${r.i}]`),
            change: 'removed',
            before: present(shownPrevious[r.i], `${livePath}[${r.i}]`)
          }
        ]
      });
    }
    for (const s of unclaimed) {
      tagged.push({
        key: [s.j, 1, s.j],
        entries: [
          {
            path: shownPath(`${path}[${s.j}]`),
            change: 'inserted',
            after: present(shownNext[s.j], `${path}[${s.j}]`)
          }
        ]
      });
    }
    tagged.sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2]);
    return tagged.flatMap((item) => item.entries);
  };

  const walk = (
    previous: unknown,
    next: unknown,
    shownPrevious: unknown,
    shownNext: unknown,
    path: string,
    livePath: string,
    field?: string
  ): ElementDiffEntry[] => {
    if (isDeepStrictEqual(previous, next)) {
      return [];
    }
    const beforeValue =
      token === undefined || field === undefined
        ? shownPrevious
        : redactField(field, shownPrevious);
    const afterValue =
      token === undefined || field === undefined ? shownNext : redactField(field, shownNext);
    if (isObject(beforeValue) && isObject(afterValue) && isObject(previous) && isObject(next)) {
      return [...new Set([...Object.keys(beforeValue), ...Object.keys(afterValue)])].flatMap(
        (key) =>
          walk(
            previous[key],
            next[key],
            beforeValue[key],
            afterValue[key],
            path === '' ? key : `${path}.${key}`,
            livePath === '' ? key : `${livePath}.${key}`,
            key
          )
      );
    }
    if (
      Array.isArray(beforeValue) &&
      Array.isArray(afterValue) &&
      Array.isArray(previous) &&
      Array.isArray(next)
    ) {
      return listEdits(previous, next, beforeValue, afterValue, path, livePath);
    }
    return [
      {
        path: shownPath(path),
        ...(livePath === path ? {} : { livePath: shownPath(livePath) }),
        ...(beforeValue === undefined ? {} : { before: present(beforeValue, path) }),
        ...(afterValue === undefined ? {} : { after: present(afterValue, path) })
      }
    ];
  };
  return walk(
    before,
    after,
    project === undefined ? before : project(before),
    project === undefined ? after : project(after),
    '',
    ''
  );
}

const editorBackup = type({
  backupId: 'string',
  context: 'string',
  url: 'string',
  kind: `'automation' | 'script' | 'scene' | 'dashboard'`,
  id: 'string',
  createdAt: 'string',
  config: 'unknown'
});

const componentBackup = type({
  backupId: 'string',
  context: 'string',
  url: 'string',
  kind: `'custom-component'`,
  id: 'string',
  createdAt: 'string',
  ssh: 'string',
  install,
  manifest: 'unknown',
  files: type({ path: 'string', base64: 'string' }).array()
});

/** Whole storage items: dashboards keep `{ meta, body | null }`, helpers their stored settings. */
const storageBackup = type({
  backupId: 'string',
  context: 'string',
  url: 'string',
  kind: `'dashboard' | 'helper'`,
  version: '2',
  id: 'string',
  createdAt: 'string',
  config: 'unknown'
});

const backupSchema = editorBackup.or(componentBackup).or(storageBackup);

export type EditorBackup = typeof editorBackup.infer;
export type ComponentBackup = typeof componentBackup.infer;
export type StorageBackup = typeof storageBackup.infer;
export type Backup = typeof backupSchema.infer;

const backupPath = (folder: string, backupId: string) => join(folder, `${backupId}.json`);

/** `<UTC yyyyMMddTHHmmssZ>-<6 random hex>`. */
function newBackupId(now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  return `${stamp}-${randomBytes(3).toString('hex')}`;
}

const safeBackupId = (id: string): boolean => /^[A-Za-z0-9._-]+$/.test(id);

export async function writeBackup(folder: string, backup: Backup): Promise<void> {
  await writeJsonFile(backupPath(folder, backup.backupId), backup);
}

/** `undefined` when no such backup file exists; rejects ids that could escape the folder. */
export async function readBackup(folder: string, backupId: string): Promise<Backup | undefined> {
  if (!safeBackupId(backupId)) {
    return undefined;
  }
  return readJsonFile(backupPath(folder, backupId), backupSchema);
}

export const backupsFolder = (context: HactlContext): string =>
  join(stateFolder(context.env, context.homedir), 'backups');

/** The backup fields the caller supplies; backUp stamps the id, context, url and time. */
export type BackupEntry =
  | Omit<EditorBackup, 'backupId' | 'context' | 'url' | 'createdAt'>
  | Omit<ComponentBackup, 'backupId' | 'context' | 'url' | 'createdAt'>
  | Omit<StorageBackup, 'backupId' | 'context' | 'url' | 'createdAt'>;

export async function backUp(
  context: HactlContext,
  active: ActiveContext,
  entry: BackupEntry
): Promise<string> {
  const backupId = newBackupId(context.now());
  await writeBackup(backupsFolder(context), {
    ...entry,
    backupId,
    context: active.context.name,
    url: baseUrl(active.context),
    createdAt: context.now().toISOString()
  });
  return backupId;
}

export const rollbackHint = (backupId: string | undefined): string | undefined =>
  backupId === undefined
    ? undefined
    : `Preview the restore with \`hactl rollback ${backupId} --dry-run\`.`;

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

const missingEditorConfig = Symbol('missing editor config');

export async function readEditorConfig(
  fetchFn: typeof fetch,
  active: ActiveContext,
  kind: ConfigKind,
  id: string
): Promise<Record<string, unknown> | null> {
  const config = await configRequest(fetchFn, active, kind, id, {
    onNotFound: async (response) => {
      if (response.headers.get('content-type')?.split(';')[0] !== 'application/json') {
        return undefined;
      }
      // The editor GET uses this JSON message for a missing entry, unlike a missing route.
      const body: unknown = await response.json().catch(() => undefined);
      return isDeepStrictEqual(body, { message: 'Resource not found' })
        ? missingEditorConfig
        : undefined;
    }
  });
  if (config === missingEditorConfig) {
    return null;
  }
  if (!isObject(config)) {
    throw new HaError(`the editor API did not return a config object for ${kind} "${id}"`);
  }
  return config;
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
  readBack: () => Promise<T>,
  onDispatchError?: (error: unknown) => void
): Promise<T> {
  try {
    if ('delete' in change) await deleteConfig(fetchFn, active, kind, id);
    else await writeConfig(fetchFn, active, kind, id, change.body);
  } catch (error) {
    if (onDispatchError === undefined) throw error;
    onDispatchError(error);
  }
  return readBack();
}
