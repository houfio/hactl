import { type } from 'arktype';
import { configHash, referencesOf, type ReferenceRule } from '../apply/store.ts';
import type { ConfigProblem, Desired, LiveRead } from '../apply/types.ts';
import { ConflictError, HaError, NotFoundError, UsageError } from '../core/errors.ts';
import { filterSearch, searchFlag, type ListFlags } from '../core/list.ts';
import { mapWithLimit, isObject, text } from '../core/util.ts';
import { compact } from '../core/util.ts';
import { getJson, parseResult, type HaReader } from '../ha/http.ts';
import type { HaSession } from '../ha/websocket.ts';
import type { ActiveContext } from '../local/active.ts';
import {
  defineKind,
  type GetEnv,
  type HaEnv,
  type WriteEnv,
  type WriteMethods,
  type KindSync
} from './kind.ts';
import { registryOwners } from './registry.ts';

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
async function rejectYamlCollision(read: HaReader, kind: ConfigKind, id: string): Promise<void> {
  const states = await read('states');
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
    const entries = await read('entityRegistry');
    const entry = registryOwners(entries, 'script').get(`script.${id}`);
    if (entry === null) throw new ConflictError(`Ambiguous script ownership for ${id}`);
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

// HA validates only the supplied blocks, not their presence or the execution mode.
async function validateConfig(
  session: HaSession,
  groups: readonly { block: string; keys: readonly string[] }[],
  desired: Desired<unknown, Record<string, unknown>>
): Promise<ConfigProblem[]> {
  const sent: Record<string, unknown> = {};
  const problems: ConfigProblem[] = [];
  const mode = desired.write['mode'];
  if (
    mode !== undefined &&
    (typeof mode !== 'string' || !['single', 'restart', 'queued', 'parallel'].includes(mode))
  )
    problems.push({ path: 'mode', message: 'Expected single, restart, queued or parallel' });
  const blueprint = desired.write['use_blueprint'];
  if (
    blueprint !== undefined &&
    (!isObject(blueprint) || typeof blueprint['path'] !== 'string' || !blueprint['path'].trim())
  )
    problems.push({ path: 'use_blueprint.path', message: 'Expected a blueprint path' });
  const fileKeys = new Map<string, string>();
  for (const { block, keys } of groups) {
    const key = keys.find((candidate) => Object.hasOwn(desired.write, candidate));
    if (key === undefined) {
      if (block !== 'conditions' && blueprint === undefined)
        problems.push({ path: keys[0]!, message: 'Required block is missing' });
    } else if (
      !Array.isArray(desired.write[key]) &&
      !isObject(desired.write[key]) &&
      !(block === 'conditions' && typeof desired.write[key] === 'string')
    ) {
      problems.push({ path: key, message: 'Expected a mapping or list' });
    } else {
      sent[block] = desired.write[key];
      fileKeys.set(block, key);
    }
  }
  if (Object.keys(sent).length === 0) {
    return problems;
  }
  const answer = parseResult(
    validationAnswer,
    await session.send('validate_config', sent),
    'validate_config'
  );
  for (const block of fileKeys.keys()) {
    if (!Object.hasOwn(answer, block))
      throw new HaError(`validate_config returned no result for ${block}`);
  }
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

function editorReferences(
  kind: ConfigKind,
  body: unknown,
  rules: Readonly<Record<string, ReferenceRule>>
) {
  const refs = referencesOf(body, rules);
  // Scenes store entity IDs as mapping keys instead of entity_id values.
  if (kind === 'scene' && isObject(body) && isObject(body['entities'])) {
    for (const ref of referencesOf({ entity_id: Object.keys(body['entities']) }, rules)) {
      refs.push({ ...ref, path: `entities.${ref.id}` });
    }
  }
  return refs;
}

const editorWrite = (
  kind: ConfigKind
): WriteMethods<unknown, unknown, Record<string, unknown>, Record<string, unknown>> => {
  const groups = validateGroups[kind];
  return {
    canCreate: true,
    checksReferences: true,
    canDelete: true,

    checkId() {},

    read: (env, id) => editorRead(env, kind, id),

    async prepare(id, input, _live, referenceRules) {
      return {
        form: storedForm(kind, id, input),
        write: input,
        refs: editorReferences(kind, input, referenceRules)
      };
    },

    async check({ read }, id, operation) {
      if (operation === 'create') {
        await rejectYamlCollision(read, kind, id);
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

interface EditorSummary {
  readonly id?: string | undefined;
  readonly entity: string;
  readonly name?: string;
  readonly state?: string;
  readonly lastTriggered?: string;
  readonly hash?: string;
}

const editorKind = <N extends ConfigKind>(
  kind: N,
  order: number,
  syncOrder: number,
  provides?: KindSync['provides']
) => {
  const folder = `${kind}s`;
  const summaries = async ({ read }: HaEnv, ambiguous?: Set<string>): Promise<EditorSummary[]> => {
    const states = (await read('states')).filter((row) => row.entity_id.startsWith(`${kind}.`));
    // A renamed script keeps its editor key in the registry, not its object ID.
    const scripts = new Map<string, string | undefined>();
    if (kind === 'script' && states.length) {
      const rows = await read('entityRegistry');
      const owners = registryOwners(rows, kind);
      for (const row of rows) {
        if (row.platform !== kind || !row.unique_id) continue;
        const owner = owners.get(`${kind}.${row.unique_id}`);
        scripts.set(row.entity_id, owner?.unique_id);
        if (owner === null) ambiguous?.add(row.unique_id);
      }
    }
    return states
      .map((state) =>
        compact({
          id: scripts.has(state.entity_id)
            ? scripts.get(state.entity_id)
            : entityConfigId(kind, state.entity_id, state.attributes),
          entity: state.entity_id,
          name: text(state.attributes['friendly_name']),
          state: state.state,
          lastTriggered: text(state.attributes['last_triggered'])
        })
      )
      .sort((a, b) => a.entity.localeCompare(b.entity));
  };
  const project = (row: EditorSummary) => ({
    id: row.id ?? '',
    name: row.name,
    texts: [row.entity]
  });
  const candidates = async (env: GetEnv) => {
    // A shared editor key identifies one document, not its runtime owner.
    const ambiguous = new Set<string>();
    const rows = await summaries(env, ambiguous);
    const items = rows.flatMap((row) => (row.id ? [project(row)] : []));
    for (const id of ambiguous) items.push({ id, name: undefined, texts: [] });
    return items.map((item) =>
      Object.assign(item, {
        load: () => fetchConfig(env.context.fetch, env.active, kind, item.id)
      })
    );
  };
  const inventory = async (env: GetEnv) =>
    (await candidates(env)).map(({ load, ...item }) =>
      Object.assign(item, { verify: async () => (await load()) !== null })
    );
  return defineKind({
    search: inventory,
    documents: {
      list: candidates,
      references: (body, rules) => editorReferences(kind, body, rules)
    },
    name: kind,
    async removedTargets(id: string, read: GetEnv['read']) {
      const entity = registryOwners(await read('entityRegistry'), kind).get(
        `${kind}.${id}`
      )?.entity_id;
      const targets = kind === 'script' ? [{ kind: 'service', id: `script.${id}` }] : [];
      if (entity) targets.push({ kind: 'entity', id: entity });
      return { targets, complete: !!entity };
    },
    brief: 'editor-managed only',
    get: {
      brief: `List ${folder}, or show one's full config`,
      notice: 'Use id for edits and entity for runtime queries. Stored configs need admin access.',
      help: `List: JSON array sorted by entity. Fields: id, entity, name, state, lastTriggered, hash. Absent fields are omitted. YAML-defined entries have no hash; entries without a config ID have no id.

One: pass the editor config id to include config. Live fields are omitted if no entity matches. Missing or YAML-only configs fail with not_found. Check YAML with hactl check. HTTP 401 from the editor API is ha_error.

Edit: use config as the file for hactl apply ${kind}. Pass hash (SHA-256 of canonical JSON) as --if-hash. Review output before sharing it.

Use the config "id" for hactl related ${kind} <id>. Use the runtime "entity" for hactl related entity <entity>${kind === 'scene' ? '' : ' or hactl traces <entity>'}.

--limit applies before fetching configs. --count returns {"count": n} without fetching any. Both are list-only and mutually exclusive.`,
      examples: [
        `hactl get ${kind}`,
        `hactl get ${kind} --limit 5`,
        `hactl get ${kind} evening_lights`
      ],
      idBrief: `${kind} config ID`,
      flags: { search: searchFlag('config ID, runtime entity ID and name') },
      check(flags: ListFlags & { search?: string }, id) {
        if (id !== undefined && flags.search !== undefined)
          throw new UsageError('--search requires a list');
      },
      list: async (env, flags: ListFlags & { search?: string }) =>
        filterSearch(await summaries(env), flags.search, project),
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
        const live = await editorRead(env, kind, id);
        if (live.absent) {
          throw new NotFoundError(
            `${kind} "${id}" does not exist`,
            `Run \`hactl get ${kind}\` to find a config ID with a hash.`
          );
        }
        const item = (await summaries(env)).find((row) => row.id === id);
        return compact({
          ...item,
          id,
          hash: live.hash,
          config: live.raw
        });
      }
    },
    write: {
      order,
      exampleId: 'evening',
      deleteHelp:
        'Use the editor config ID, not the runtime entity ID. YAML-defined items are read-only.',
      help: `Use the editor config id, not the entity ID. Supply the stored config object, not the full get result. An existing YAML definition blocks creation.${kind === 'scene' ? '' : ` Unless supplied by a blueprint, require ${kind === 'script' ? 'sequence' : 'triggers and actions (singular keys also accepted)'}. Modes: single, restart, queued, parallel. HA validates blocks, not runtime activation. Validation failures appear in errors and block writes with config_invalid.`}`,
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
      ...(kind === 'scene' ? { deferredCheck: 'scene_activation' } : {}),
      inventory,
      folder,
      representation:
        'Stored editor config as YAML. Use the config id, not the runtime entity ID. YAML-defined items cannot be exported.',
      order: syncOrder,
      ...(provides === undefined ? {} : { provides }),
      createsEntities: true
    },
    related: { identities: summaries }
  });
};

export const automation = editorKind('automation', 0, 6);
export const script = editorKind('script', 1, 4, async (id, read, creating) => {
  const entry = registryOwners(await read('entityRegistry'), 'script').get(`script.${id}`);
  // The direct action keeps the editor ID even when its entity is renamed.
  return [
    ...(entry === null || (!entry && !creating)
      ? []
      : [{ kind: 'entity', id: entry?.entity_id ?? `script.${id}` }]),
    { kind: 'service', id: `script.${id}` }
  ];
});
export const scene = editorKind('scene', 2, 5);
