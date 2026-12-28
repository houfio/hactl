import { type } from 'arktype';
import { configHash } from '../apply/store.ts';
import type { ApplyEnv, LiveRead } from '../apply/types.ts';
import {
  HaCommandError,
  HaError,
  NotFoundError,
  TimeoutError,
  UnreachableError
} from '../core/errors.ts';
import {
  checkDiagnosticsFlags,
  filterSearch,
  searchFlag,
  filterFlag,
  findById,
  type ListFlags
} from '../core/list.ts';
import { byId, compact, flag } from '../core/util.ts';
import { getDiagnostics, getJson, parseResult, type HaReader } from '../ha/http.ts';
import type { configEntries } from '../ha/schemas.ts';
import { nullableText } from '../ha/schemas.ts';
import type { HaSession } from '../ha/websocket.ts';
import {
  type KindDefinition,
  defineKind,
  type GetEnv,
  type WriteEnv,
  type WriteMethods
} from './kind.ts';

/** Only the fields hactl reads; HA adds fields over time, so the rest is ignored. */
const configEntry = type({
  entry_id: 'string',
  domain: 'string',
  'title?': 'string',
  'source?': 'string',
  'state?': 'string',
  'reason?': nullableText,
  'supports_unload?': 'boolean | null',
  'supports_reconfigure?': 'boolean',
  'disabled_by?': nullableText,
  'num_subentries?': 'number',
  'modified_at?': 'number'
});
type ConfigEntry = typeof configEntry.infer;

const singleEntry = type({ config_entry: configEntry });
const restartBody = type({ require_restart: 'boolean' });

/** The entry in `get integration <id>` print form, which is also its file form. */
const entryForm = (entry: (typeof configEntries.infer)[number]) =>
  compact({
    id: entry.entry_id,
    domain: entry.domain,
    title: entry.title,
    state: entry.state,
    reason: entry.reason ?? undefined,
    disabled: flag(entry.disabled_by),
    source: entry.source,
    supportsUnload: entry.supports_unload ?? undefined,
    supportsReconfigure: entry.supports_reconfigure ?? undefined
  });

/** HA's own not_found is the only evidence of a missing entry; anything else is a failure. */
async function readConfigEntry(session: HaSession, id: string): Promise<ConfigEntry | undefined> {
  const command = 'config_entries/get_single';
  try {
    const result = await session.send(command, { entry_id: id });
    return parseResult(singleEntry, result, command).config_entry;
  } catch (error) {
    if (error instanceof HaCommandError && error.haCode === 'not_found') {
      return undefined;
    }
    throw error;
  }
}

const entryApi = (id: string, suffix = ''): string =>
  `/api/config/config_entries/entry/${encodeURIComponent(id)}${suffix}`;

const missing = Symbol('missing entry');

async function entryRequest(
  env: ApplyEnv,
  id: string,
  suffix: string,
  method: 'POST' | 'DELETE'
): Promise<unknown> {
  const result = await getJson(env.context.fetch, env.active, entryApi(id, suffix), {
    method,
    onNotFound: () => missing
  });
  if (result === missing) {
    throw new NotFoundError(`integration "${id}" does not exist`);
  }
  return result;
}

const stateReason = (entry: ConfigEntry): string =>
  `"${entry.state ?? 'unknown'}"${
    entry.reason === undefined || entry.reason === null ? '' : ` (${entry.reason})`
  }`;

/** What the entry reads as after a request that may have run. */
async function outcomeOf(env: WriteEnv, id: string): Promise<string> {
  try {
    const entry = await readConfigEntry(env.session, id);
    return entry === undefined
      ? 'the entry no longer exists'
      : `the entry now reads as state ${stateReason(entry)}`;
  } catch {
    return 'the entry could not be reread';
  }
}

interface Impact {
  readonly removedEntities: readonly string[];
  readonly removedDevices: readonly string[];
  readonly unlinkedDevices: readonly string[];
}

async function impactOf(read: HaReader, id: string): Promise<Impact> {
  const [entities, devices] = await Promise.all([read('entityRegistry'), read('deviceRegistry')]);
  return {
    removedEntities: entities
      .filter((entity) => entity.config_entry_id === id)
      .map((entity) => entity.entity_id)
      .sort(),
    removedDevices: devices
      .filter((device) => device.config_entries?.length === 1 && device.config_entries[0] === id)
      .map((device) => device.id)
      .sort(),
    unlinkedDevices: devices
      .filter(
        (device) =>
          (device.config_entries?.length ?? 0) > 1 && device.config_entries?.includes(id) === true
      )
      .map((device) => device.id)
      .sort()
  };
}

/** The config entry in `get integration <id>` print form, which is also its file form. */
const readEntry = async (
  env: WriteEnv,
  id: string
): Promise<LiveRead<Record<string, unknown>, ConfigEntry>> => {
  const entry = await readConfigEntry(env.session, id);
  if (entry === undefined) {
    return { absent: true };
  }
  const form = entryForm(entry);
  return { absent: false, form, hash: configHash(form), raw: entry };
};

const integrationWrite = {
  canCreate: false,
  canDelete: true,

  checkId() {},

  read: readEntry,

  async diff({ read }, _id, live) {
    const impact = await impactOf(read, live.absent ? '' : live.raw.entry_id);
    const entry = live.absent ? undefined : live.raw;
    return {
      diff: {
        entities: { removed: impact.removedEntities },
        devices: { removed: impact.removedDevices, unlinked: impact.unlinkedDevices }
      },
      entry: live.absent ? undefined : live.form,
      subentries: entry?.num_subentries ?? 0
    };
  },

  async write(env, id) {
    let result: unknown;
    try {
      result = await entryRequest(env, id, '', 'DELETE');
    } catch (error) {
      if (error instanceof UnreachableError || error instanceof TimeoutError) {
        throw new HaError(
          `the delete request for "${id}" may have reached Home Assistant: the outcome is unknown (${await outcomeOf(env, id)})`
        );
      }
      throw error;
    }
    const { require_restart: restartRequired } = parseResult(
      restartBody,
      result,
      `DELETE ${entryApi(id)}`
    );
    const after = await readConfigEntry(env.session, id).catch((error: unknown) => {
      throw new HaError(
        `cannot verify the removal of "${id}": ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    });
    if (after !== undefined) {
      throw new HaError(
        `Home Assistant accepted the removal of "${id}", but the entry still exists`
      );
    }
    return { back: { absent: true }, extras: { restartRequired } };
  }
} satisfies Omit<WriteMethods<Record<string, unknown>, ConfigEntry>, 'prepare'>;

interface IntegrationFlags extends ListFlags {
  readonly search?: string;
  readonly domain?: string;
  readonly status?: string;
  readonly diagnostics?: boolean;
}

type Integration = ReturnType<typeof entryForm> & { readonly supportsOptions?: boolean };

export function toIntegrations(entries: typeof configEntries.infer): Integration[] {
  return entries
    .map((entry) =>
      compact({ ...entryForm(entry), supportsOptions: entry.supports_options ?? undefined })
    )
    .sort(byId);
}

/** Not loaded and not user-disabled: an entry HA could not set up. */
export function isUnhealthyEntry(entry: (typeof configEntries.infer)[number]): boolean {
  return entry.state !== 'loaded' && entry.disabled_by !== 'user';
}

const ids = async (env: { read: GetEnv['read'] }): Promise<ReadonlySet<string>> =>
  new Set((await env.read('configEntries')).map((entry) => entry.entry_id));

const searchItem = (entry: Integration) => ({
  id: entry.id,
  name: entry.title,
  texts: [entry.domain]
});

export const integration = defineKind({
  removedTargets(_id: string, _read: GetEnv['read'], diff: unknown) {
    const { entities, devices } = type({
      entities: { removed: 'string[]' },
      devices: { removed: 'string[]' }
    }).assert(diff);
    return {
      complete: true,
      targets: [
        ...entities.removed.map((id) => ({ kind: 'entity', id })),
        ...devices.removed.map((id) => ({ kind: 'device', id }))
      ]
    };
  },
  name: 'integration' as const,
  get: {
    brief: 'List integration config entries and their states, or show one entry',
    help: `Prints a JSON array sorted by config entry ID. An integration can have multiple
entries. Fields: "id", "domain", "title", "state", "reason" and "disabled", when
available. With an entry ID, prints one object plus "source", "supportsOptions", "supportsUnload" and
"supportsReconfigure". An ID not found after filtering fails with not_found.

Pass the entry ID, not the domain, to hactl related integration <id>.
"source" describes how HA created the entry, not helper ownership.
"supportsOptions" means HA offers an options flow, not an editable export.
Use hactl flow options <entry-id> to begin. See hactl flow available for
creation handlers. Availability does not guarantee every step is supported.

To reload an entry, use hactl call homeassistant.reload_config_entry
--data '{"entry_id":"<entry-id>"}'.

--domain and --status match exact values and combine. No matches give []. --limit
caps the sorted list. --count prints {"count": n}. Neither works with an ID, and they
cannot be combined.

--diagnostics needs an entry ID and prints that entry's diagnostics download as
Home Assistant returns it — the same JSON the UI downloads, unredacted beyond
what the integration itself redacts. The read needs an admin token, can be
several megabytes, and fails with not_found when the entry's integration offers
no config entry diagnostics.`,
    examples: [
      `hactl get integration --status setup_error`,
      `hactl get integration --domain mqtt --count`,
      `hactl get integration 01JGFNKZ2GMEHB2BFZ2FAEXAMPLE --diagnostics`
    ],
    idBrief: 'Config entry ID',
    flags: {
      search: searchFlag('entry ID, title and domain'),
      domain: filterFlag('Only entries of this integration domain, e.g. mqtt', 'domain'),
      status: filterFlag('Only entries in this state, e.g. loaded, setup_error', 'state'),
      diagnostics: {
        type: 'switch',
        brief: "Print the entry's diagnostics download (admin token, needs an ID)"
      }
    },
    check: (flags, id) =>
      checkDiagnosticsFlags(flags, id, [flags.search, flags.domain, flags.status]),
    list: async (env, flags) =>
      filterSearch(
        toIntegrations(await env.read('configEntries')).filter(
          (entry) =>
            (flags.domain === undefined || entry.domain === flags.domain) &&
            (flags.status === undefined || entry.state === flags.status)
        ),
        flags.search,
        searchItem
      ),
    summary: ['id', 'domain', 'title', 'state', 'reason', 'disabled'],
    one: async (env, id, flags) => {
      if (flags.diagnostics !== true) {
        return undefined;
      }
      const entry = findById(toIntegrations(await env.read('configEntries')), id, 'integration');
      const handlers = new Map(
        (await env.read('diagnostics')).map((item) => [item.domain, item.handlers])
      );
      if (handlers.get(entry.domain)?.config_entry !== true) {
        throw new NotFoundError(`integration "${id}" offers no diagnostics`);
      }
      return getDiagnostics(env.context.fetch, env.active, id);
    }
  },
  write: {
    order: 10,
    exampleId: '01JGFNKZ2GMEHB2BFZ2FAEXAMPLE',
    deleteHelp:
      'Use the entry ID, not the domain. Preview lists removed entities, removed or unlinked devices and the subentry count. References to removed entities stay. The result includes restartRequired. To reload instead, use hactl call homeassistant.reload_config_entry.',
    input: { type: 'none' },
    ...integrationWrite
  },
  related: {
    // `config_entries/get` is not admin-only, unlike `config_entries/get_single`.
    itemType: 'config_entry',
    ids
  },
  async search(env) {
    return toIntegrations(await env.read('configEntries')).map(searchItem);
  }
} satisfies KindDefinition<IntegrationFlags, Integration>);
