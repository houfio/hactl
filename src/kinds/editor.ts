import type { ActiveContext } from '../active.ts';
import { rejectYamlCollision } from '../config-refs.ts';
import { configHash, referencesOf, type ConfigKind } from '../config-store.ts';
import { HaError } from '../errors.ts';
import { getJson } from '../ha.ts';
import { isObject } from '../util.ts';
import type { KindAdapter } from './index.ts';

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
 * recursively, except inside the keys in serviceRenameSkips.
 */
export const storedForm = (kind: ConfigKind, id: string, config: unknown): unknown => {
  const shaped =
    !isObject(config) || kind === 'scene'
      ? config
      : kind === 'automation'
        ? Object.fromEntries(
            Object.entries(renameService(config) as Record<string, unknown>).map(([key, value]) => {
              const plural = Object.hasOwn(sectionKeys, key) ? sectionKeys[key] : undefined;
              return [plural === undefined || Object.hasOwn(config, plural) ? key : plural, value];
            })
          )
        : renameService(config);
  return kind !== 'script' && isObject(shaped) && !Object.hasOwn(shaped, 'id')
    ? { id, ...shaped }
    : shaped;
};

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

export const editorAdapter = (kind: ConfigKind): KindAdapter => ({
  kind,
  input: 'file',
  canCreate: true,
  canDelete: true,

  checkId() {},

  async read({ context, active }, id) {
    const config = await fetchConfig(context.fetch, active, kind, id);
    if (config === null) {
      return { absent: true };
    }
    return {
      absent: false,
      form: storedForm(kind, id, config),
      // The stored config hash: the value `get <kind> <id>` prints for --if-hash.
      hash: configHash(config),
      raw: config
    };
  },

  async prepare(_env, id, input) {
    return { form: storedForm(kind, id, input), write: input, refs: referencesOf(input) };
  },

  async check({ session }, id, operation) {
    if (operation === 'create') {
      await rejectYamlCollision(session!, kind, id);
    }
  },

  async write({ context, active }, id, desired) {
    await configRequest(
      context.fetch,
      active,
      kind,
      id,
      desired === undefined ? { method: 'DELETE' } : { method: 'POST', body: desired.write }
    );
    return {};
  }
});
