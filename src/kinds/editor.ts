import { type } from 'arktype';
import { configHash, referencesOf } from '../apply/store.ts';
import type { ConfigProblem, Desired, LiveRead } from '../apply/types.ts';
import { ConflictError, HaError, NotFoundError, UsageError } from '../core/errors.ts';
import { isObject, text } from '../core/util.ts';
import { compact } from '../core/util.ts';
import { getJson, parseResult, readHa } from '../ha/http.ts';
import type { HaSession } from '../ha/websocket.ts';
import type { ActiveContext } from '../local/active.ts';
import { entityIds } from './entity.ts';
import { referenceRules } from './index.ts';
import { defineKind, type WriteEnv, type WriteMethods } from './kind.ts';

/** The three automation-layer config kinds HA's editor UI manages. */
const configKinds = ['automation', 'script', 'scene'] as const;
type ConfigKind = (typeof configKinds)[number];

/** Where an entity of `kind` carries its editor config id: the `id` attribute, except scripts use the object id. */
function entityConfigId(
  kind: ConfigKind,
  entityId: string,
  attributes: Readonly<Record<string, unknown>>
): string | undefined {
  if (kind === 'script') {
    return entityId.split('.')[1];
  }
  return typeof attributes['id'] === 'string' ? attributes['id'] : undefined;
}

/** Refuses a create over a same-id YAML-defined entity. */
export async function rejectYamlCollision(
  session: HaSession,
  kind: ConfigKind,
  id: string
): Promise<void> {
  const states = await readHa(session, 'states');
  const matchingState = states.find(
    (state) =>
      state.entity_id.startsWith(`${kind}.`) &&
      entityConfigId(kind, state.entity_id, state.attributes) === id
  );
  let yamlEntityId = matchingState?.entity_id;
  if (
    yamlEntityId === undefined &&
    kind === 'script' &&
    states.some((state) => state.entity_id.startsWith('script.'))
  ) {
    const entries = await readHa(session, 'entityRegistry');
    const entry = entries.find(
      (item) =>
        item.entity_id.startsWith('script.') && item.platform === 'script' && item.unique_id === id
    );
    if (entry !== undefined && states.some((state) => state.entity_id === entry.entity_id)) {
      yamlEntityId = entry.entity_id;
    }
  }
  if (yamlEntityId !== undefined) {
    throw new ConflictError(
      `${kind} "${id}" is already defined in YAML as ${yamlEntityId}`,
      'Use a different config ID, or edit the existing definition in YAML.'
    );
  }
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
const storedForm = (kind: ConfigKind, id: string, config: unknown): unknown => {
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
      / returned HTTP (404|405)\b/.test(error.message)
    ) {
      throw new HaError(error.message, editorHint);
    }
    throw error;
  }
}

/** `null` when no editor-managed config with this id exists. */
function fetchConfig(
  fetchFn: typeof fetch,
  active: ActiveContext,
  kind: ConfigKind,
  id: string
): Promise<unknown | null> {
  return configRequest(fetchFn, active, kind, id, { onNotFound: () => null });
}

const editorRead = async (
  env: WriteEnv,
  kind: ConfigKind,
  id: string
): Promise<LiveRead<unknown, unknown>> => {
  const config = await fetchConfig(env.context.fetch, env.active, kind, id);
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
};

/** One block's `validate_config` answer; paths are relative to the submitted block. */
const validatedBlock = type({
  valid: 'boolean',
  error: 'string | null',
  'errors?': type({ message: 'string', path: '(string | number)[]' }).array()
});
const validationAnswer = type({ '[string]': validatedBlock });

/**
 * The `validate_config` block each file key feeds, plural first so a file holding
 * both keys validates the one HA's POST keeps. Scenes have no dry validation.
 */
const validateGroups: Readonly<
  Record<ConfigKind, readonly { block: string; keys: readonly string[] }[] | undefined>
> = {
  automation: [
    { block: 'triggers', keys: ['triggers', 'trigger'] },
    { block: 'conditions', keys: ['conditions', 'condition'] },
    { block: 'actions', keys: ['actions', 'action'] }
  ],
  script: [{ block: 'actions', keys: ['sequence'] }],
  scene: undefined
};

const haPath = (key: string, path: readonly (string | number)[]): string =>
  key + path.map((part) => (typeof part === 'number' ? `[${part}]` : `.${part}`)).join('');

/** Sends the present blocks as written in one `validate_config`; [] when the file has none. */
async function validateConfig(
  session: HaSession,
  groups: readonly { block: string; keys: readonly string[] }[],
  desired: Desired<unknown, Record<string, unknown>>
): Promise<ConfigProblem[]> {
  const sent: Record<string, unknown> = {};
  const fileKeys = new Map<string, string>();
  for (const { block, keys } of groups) {
    const key = keys.find((candidate) => Object.hasOwn(desired.write, candidate));
    if (key !== undefined) {
      sent[block] = desired.write[key];
      fileKeys.set(block, key);
    }
  }
  if (Object.keys(sent).length === 0) {
    return [];
  }
  const answer = parseResult(
    validationAnswer,
    await session.send('validate_config', sent),
    'validate_config'
  );
  const problems: ConfigProblem[] = [];
  for (const [block, result] of Object.entries(answer)) {
    if (result.valid) {
      continue;
    }
    const key = fileKeys.get(block) ?? block;
    if (result.errors === undefined || result.errors.length === 0) {
      problems.push({ path: key, message: result.error ?? 'invalid' });
      continue;
    }
    for (const error of result.errors) {
      problems.push({ path: haPath(key, error.path), message: error.message });
    }
  }
  return problems;
}

const editorWrite = (
  kind: ConfigKind
): WriteMethods<unknown, unknown, Record<string, unknown>, Record<string, unknown>> => {
  const groups = validateGroups[kind];
  return {
    canCreate: true,
    canDelete: true,

    checkId() {},

    read: (env, id) => editorRead(env, kind, id),

    async prepare(_env, id, input) {
      return {
        form: storedForm(kind, id, input),
        write: input,
        refs: referencesOf(input, referenceRules)
      };
    },

    async check({ session }, id, operation) {
      if (operation === 'create') {
        await rejectYamlCollision(session, kind, id);
      }
    },

    ...(groups === undefined
      ? {}
      : {
          validate: (
            { session }: WriteEnv,
            _id: string,
            desired: Desired<unknown, Record<string, unknown>>
          ) => validateConfig(session, groups, desired)
        }),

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
  };
};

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

const resources = {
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
} as const satisfies Record<'automations' | 'scripts' | 'scenes', ConfigResource>;

interface EditorSummary {
  readonly id?: string | undefined;
  readonly entity: string;
  readonly name?: string;
  readonly state?: string;
  readonly lastTriggered?: string;
  readonly hash?: string;
}

const editorKind = <N extends ConfigKind>(
  resource: ConfigResource & { kind: N },
  order: number,
  syncOrder: number,
  provides?: (id: string) => readonly { readonly kind: string; readonly id: string }[]
) => {
  const { kind, plural } = resource;
  return defineKind({
    name: kind,
    plural,
    brief: 'editor-managed only',
    get: {
      brief: `List ${plural}, or show one's full config`,
      help: `Without an ID, prints a JSON array of ${plural} sorted by "entity":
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
  hactl get ${plural} evening_lights`,
      idBrief: `${kind} config ID`,
      list: async (env): Promise<EditorSummary[]> => {
        const current = await env.read('states');
        return current
          .filter((state) => state.entity_id.startsWith(`${kind}.`))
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
      },
      summary: ['id', 'entity', 'name', 'state', 'lastTriggered', 'hash'],
      enrich: (env, items) =>
        mapWithLimit(items, 8, async (item) => {
          const config =
            item.id === undefined
              ? null
              : await fetchConfig(env.context.fetch, env.active, kind, item.id);
          return Object.assign(item, config === null ? {} : { hash: configHash(config) });
        }),
      one: async (env, id) => {
        const current = await env.read('states');
        const live = await editorRead(env, kind, id);
        if (live.absent) {
          throw new NotFoundError(
            `${kind} "${id}" does not exist`,
            `Run \`hactl get ${plural}\` to find a config ID with a hash.`
          );
        }
        const entity = current
          .filter((state) => state.entity_id.startsWith(`${kind}.`))
          .find((state) => entityConfigId(kind, state.entity_id, state.attributes) === id);
        return compact({
          id,
          entity: entity?.entity_id,
          name: text(entity?.attributes['friendly_name']),
          state: entity?.state,
          lastTriggered: text(entity?.attributes['last_triggered']),
          hash: live.hash,
          config: live.raw
        });
      }
    },
    write: {
      order,
      exampleId: 'evening',
      help: `Use the editor config id, not the entity ID. Supply the stored config object, not the full get result. An existing YAML definition blocks creation.${kind === 'scene' ? '' : ' HA validation failures appear in errors and block writes with config_invalid.'}`,
      input: {
        type: 'file',
        example: {
          automation: 'alias: Evening\ntriggers: []\nactions: []',
          script: 'alias: Evening\nsequence: []',
          scene: 'name: Evening\nentities: {light.desk: {state: "on"}}'
        }[kind]
      },
      ...editorWrite(kind)
    },
    sync: {
      folder: plural,
      order: syncOrder,
      ...(provides === undefined ? {} : { provides }),
      createsEntities: true
    },
    related: {
      checkId: (id) => {
        if (!id.startsWith(`${kind}.`)) {
          throw new UsageError(`the ID for ${kind} must be an entity ID such as ${kind}.name`);
        }
      },
      ids: entityIds
    }
  });
};

export const automation = editorKind(resources.automations, 0, 6);
export const script = editorKind(resources.scripts, 1, 4, (id) => [
  { kind: 'entity', id: `script.${id}` }
]);
export const scene = editorKind(resources.scenes, 2, 5);
