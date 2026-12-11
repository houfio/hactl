import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { configHash } from '../apply/store.ts';
import type { ApplyEnv, KindAdapter } from '../apply/types.ts';
import { type HactlContext, printJson } from '../cli/context.ts';
import {
  HaCommandError,
  HaError,
  NotFoundError,
  TimeoutError,
  UnreachableError,
  UsageError
} from '../cli/errors.ts';
import {
  checkDiagnosticsFlags,
  checkListFlags,
  filterFlag,
  findById,
  idParameter,
  type ListFlags,
  listFlags,
  pick,
  printItems
} from '../cli/list.ts';
import { byId, compact, flag } from '../cli/util.ts';
import { getDiagnostics, getJson, parseResult, readHa, withHa } from '../ha/http.ts';
import type { configEntries } from '../ha/schemas.ts';
import { nullableText } from '../ha/schemas.ts';
import type { HaSession } from '../ha/websocket.ts';
import type { Concept } from './index.ts';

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

/** The entry in `get integrations <id>` print form, which is also its file form. */
const entryForm = (entry: ConfigEntry): Record<string, unknown> =>
  compact({
    id: entry.entry_id,
    domain: entry.domain,
    title: entry.title,
    state: entry.state,
    reason: entry.reason ?? undefined,
    disabled: entry.disabled_by == null ? undefined : true,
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
async function outcomeOf(env: ApplyEnv, id: string): Promise<string> {
  try {
    const entry = await readConfigEntry(env.session!, id);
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

async function impactOf(session: HaSession, id: string): Promise<Impact> {
  const [entities, devices] = await Promise.all([
    readHa(session, 'entityRegistry'),
    readHa(session, 'deviceRegistry')
  ]);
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

export const integrationAdapter: KindAdapter = {
  kind: 'integration',
  input: 'none',
  canCreate: false,
  canDelete: true,

  checkId() {},

  async read({ session }, id) {
    const entry = await readConfigEntry(session!, id);
    if (entry === undefined) {
      return { absent: true };
    }
    const form = entryForm(entry);
    return { absent: false, form, hash: configHash(form), raw: entry };
  },

  async prepare() {
    throw new UsageError('apply integration only takes --delete');
  },

  async diff({ session }, _id, live) {
    const impact = await impactOf(session!, live.absent ? '' : (live.raw as ConfigEntry).entry_id);
    const entry = live.absent ? undefined : (live.raw as ConfigEntry);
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
    const { require_restart: requireRestart } = parseResult(
      restartBody,
      result,
      `DELETE ${entryApi(id)}`
    );
    const after = await readConfigEntry(env.session!, id).catch((error: unknown) => {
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
    return { back: { absent: true }, extras: { requireRestart } };
  }
};

interface IntegrationFlags extends ListFlags {
  readonly domain?: string;
  readonly status?: string;
  readonly diagnostics?: boolean;
}

export const integrationsCommand = buildCommand<
  IntegrationFlags,
  [string | undefined],
  HactlContext
>({
  docs: {
    brief: 'List integration config entries and their states, or show one entry',
    fullDescription: `List integration config entries and their states, or show one entry

Prints a JSON array sorted by config entry ID. An integration can have multiple
entries. Fields: "id", "domain", "title", "state", "reason" and "disabled", when
available. With an entry ID, prints one object plus "source", "supportsUnload" and
"supportsReconfigure". An ID not found after filtering fails with not_found.

--domain and --status match exact values and combine. No matches give []. --limit
caps the sorted list. --count prints {"count": n}. Neither works with an ID, and they
cannot be combined.

--diagnostics needs an entry ID and prints that entry's diagnostics download as
Home Assistant returns it — the same JSON the UI downloads, unredacted beyond
what the integration itself redacts. The read needs an admin token, can be
several megabytes, and fails with not_found when the entry's integration offers
no config entry diagnostics.

  hactl get integrations --status setup_error
  hactl get integrations --domain mqtt --count
  hactl get integrations 01Jexample --diagnostics`
  },
  parameters: {
    flags: {
      domain: filterFlag('Only entries of this integration domain, e.g. mqtt', 'domain'),
      status: filterFlag('Only entries in this state, e.g. loaded, setup_error', 'state'),
      diagnostics: {
        kind: 'boolean',
        optional: true,
        brief: "Print the entry's diagnostics download (admin token, needs an ID)"
      },
      ...listFlags
    },
    positional: { kind: 'tuple', parameters: [idParameter('Config entry ID')] }
  },
  async func(flags, id) {
    checkListFlags(flags, id);
    checkDiagnosticsFlags(flags, id, [flags.domain, flags.status]);
    await withHa(this, async ({ read, active }) => {
      if (flags.diagnostics === true) {
        const entry = findById(toIntegrations(await read('configEntries')), id!, 'integration');
        const handlers = new Map(
          (await read('diagnostics')).map((item) => [item.domain, item.handlers])
        );
        if (handlers.get(entry.domain)?.config_entry !== true) {
          throw new NotFoundError(`integration "${id}" offers no diagnostics`);
        }
        printJson(this, await getDiagnostics(this.fetch, active, id!));
        return;
      }
      const entries = toIntegrations(await read('configEntries')).filter(
        (entry) =>
          (flags.domain === undefined || entry.domain === flags.domain) &&
          (flags.status === undefined || entry.state === flags.status)
      );
      printItems(
        this,
        entries,
        id,
        'integration',
        (entry) => pick(entry, ['id', 'domain', 'title', 'state', 'reason', 'disabled']),
        flags
      );
    });
  }
});

interface IntegrationFlags extends ListFlags {
  readonly domain?: string;
  readonly status?: string;
}

export interface Integration {
  readonly id: string;
  readonly domain: string;
  readonly title?: string;
  readonly state?: string;
  readonly reason?: string;
  readonly disabled?: true;
  readonly source?: string;
  readonly supportsUnload?: boolean;
  readonly supportsReconfigure?: boolean;
}

export function toIntegrations(entries: typeof configEntries.infer): Integration[] {
  return entries
    .map((entry) =>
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
      })
    )
    .sort(byId);
}

/** Not loaded and not user-disabled: an entry HA could not set up. */

/** Not loaded and not user-disabled: an entry HA could not set up. */
export function isUnhealthyEntry(entry: (typeof configEntries.infer)[number]): boolean {
  return entry.state !== 'loaded' && entry.disabled_by !== 'user';
}

export const integration: Concept = {
  name: 'integration',
  plural: 'integrations',
  get: integrationsCommand,
  apply: { adapter: integrationAdapter, order: 10 }
};
