import { buildCommand } from '@stricli/core';
import { rejectYamlCollision } from '../apply/refs.ts';
import { configHash, referencesOf, type ConfigKind } from '../apply/store.ts';
import type { KindAdapter } from '../apply/types.ts';
import { printJson, type HactlContext } from '../cli/context.ts';
import { HaError, NotFoundError } from '../cli/errors.ts';
import { checkListFlags, idParameter, listFlags, type ListFlags } from '../cli/list.ts';
import { isObject, text } from '../cli/util.ts';
import { compact } from '../cli/util.ts';
import { getJson, withHa } from '../ha/http.ts';
import { type ActiveContext, resolveActiveContext } from '../local/active.ts';
import type { Concept } from './index.ts';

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

interface ConfigResource {
  readonly kind: ConfigKind;
  readonly plural: string;
  /** Extra help lines for this kind's follow-up commands. */
  readonly followUp: string;
}

/** `task` on each item, at most `limit` in flight. */
async function mapWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (let index = next++; index < items.length; index = next++) {
      // eslint-disable-next-line no-await-in-loop -- Sequential within a worker; the cap comes from worker count.
      results[index] = await task(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

const resources: Record<'automations' | 'scripts' | 'scenes', ConfigResource> = {
  automations: {
    kind: 'automation',
    plural: 'automations',
    followUp:
      'Pass the returned "entity", not the config "id", to `hactl related automation <entity>`\n' +
      'or `hactl traces <entity>`.'
  },
  scripts: {
    kind: 'script',
    plural: 'scripts',
    followUp:
      'Pass the returned "entity", not the config "id", to `hactl related script <entity>`\n' +
      'or `hactl traces <entity>`.'
  },
  scenes: {
    kind: 'scene',
    plural: 'scenes',
    followUp: 'Pass the returned "entity", not the config "id", to `hactl related scene <entity>`.'
  }
};

function configResourceCommand(resource: ConfigResource) {
  const { kind, plural } = resource;
  return buildCommand<ListFlags, [string | undefined], HactlContext>({
    docs: {
      brief: `List ${plural}, or show one's full config`,
      fullDescription: `List ${plural}, or show one's full config

Without an ID, prints a JSON array of ${plural} sorted by "entity":
{ "id", "entity", "name", "state", "lastTriggered", "hash" } with absent fields
omitted, or [] if there are no matches. "id" is the editor config ID, "entity" the
entity ID, and "hash" the SHA-256 of the stored config's canonical JSON (recursively
sorted keys). Pass it as --if-hash <sha256> to \`hactl apply ${kind} <id>\`. Entities
without an editor config, YAML-defined ones included, appear without "hash". An
entity with no config ID appears without "id" too.

--limit caps the sorted list before configs are fetched. --count prints {"count": n}
without fetching configs. Neither works with an ID, and they cannot be combined.

With a config ID, prints { "id", "entity", "name", "state", "lastTriggered",
"hash", "config" }: the ${kind}'s stored configuration plus the
matching live entity's fields. All entity fields are omitted if no live entity
matches. An ID with no editor config fails with not_found, including
YAML-defined ${plural}. Use \`hactl check\` to validate YAML. \`hactl apply\`
cannot update it.

Fetching stored configs needs an admin token. An HTTP 401 from the editor config API
fails with ha_error. --count does not call that API.

${resource.followUp}

Review the output before sharing it.

  hactl get ${plural}
  hactl get ${plural} --limit 5
  hactl get ${plural} evening_lights`
    },
    parameters: {
      flags: { ...listFlags },
      positional: { kind: 'tuple', parameters: [idParameter(`${kind} config ID`)] }
    },
    async func(this: HactlContext, flags, id) {
      checkListFlags(flags, id);
      const active = await resolveActiveContext(this);
      await withHa(
        this,
        async ({ read }) => {
          const current = await read('states');
          const entities = current.filter((state) => state.entity_id.startsWith(`${kind}.`));
          if (id !== undefined) {
            const live = await editorAdapter(kind).read({ context: this, active }, id);
            if (live.absent) {
              throw new NotFoundError(
                `${kind} "${id}" does not exist`,
                `Run \`hactl get ${plural}\` to find a config ID with a hash.`
              );
            }
            const entity = entities.find(
              (state) => entityConfigId(kind, state.entity_id, state.attributes) === id
            );
            printJson(
              this,
              compact({
                id,
                entity: entity?.entity_id,
                name: text(entity?.attributes['friendly_name']),
                state: entity?.state,
                lastTriggered: text(entity?.attributes['last_triggered']),
                hash: live.hash,
                config: live.raw
              })
            );
            return;
          }
          const items = entities
            .map((state) =>
              compact({
                id: entityConfigId(kind, state.entity_id, state.attributes),
                entity: state.entity_id,
                name: text(state.attributes['friendly_name']),
                state: state.state,
                lastTriggered: text(state.attributes['last_triggered'])
              })
            )
            .sort((a, b) => a.entity.localeCompare(b.entity));
          if (flags.count === true) {
            printJson(this, { count: items.length });
            return;
          }
          const listed = flags.limit === undefined ? items : items.slice(0, flags.limit);
          const summaries = await mapWithLimit(listed, 8, async (item) => {
            const config =
              item.id === undefined ? null : await fetchConfig(this.fetch, active, kind, item.id);
            return Object.assign(item, config === null ? {} : { hash: configHash(config) });
          });
          printJson(this, summaries);
        },
        active
      );
    }
  });
}

const editorConcept = (resource: ConfigResource, order: number, syncOrder: number): Concept => ({
  name: resource.kind,
  plural: resource.plural,
  brief: 'editor-managed only',
  get: configResourceCommand(resource),
  apply: { adapter: editorAdapter(resource.kind), order },
  sync: { folder: resource.plural, file: 'yaml', order: syncOrder }
});

export const automation = editorConcept(resources.automations, 0, 3);
export const script = editorConcept(resources.scripts, 1, 1);
export const scene = editorConcept(resources.scenes, 2, 2);

interface ConfigResource {
  readonly kind: ConfigKind;
  readonly plural: string;
  /** Extra help lines for this kind's follow-up commands. */
  readonly followUp: string;
}

/** `task` on each item, at most `limit` in flight. */
