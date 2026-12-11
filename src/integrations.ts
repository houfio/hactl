import { type } from 'arktype';
import { adminHint, type ActiveContext } from './active.ts';
import type { ApplyEnv, KindAdapter } from './apply.ts';
import { configHash } from './config-store.ts';
import {
  AdminRequiredError,
  HaCommandError,
  HaError,
  NotFoundError,
  TimeoutError,
  UnauthorizedError,
  UnreachableError,
  UsageError
} from './errors.ts';
import { getConfig, getJson, parseResult, readHa } from './ha.ts';
import { compact, nullableText } from './resources.ts';
import type { HaSession } from './ws.ts';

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
async function readConfigEntry(
  session: HaSession,
  active: ActiveContext,
  id: string
): Promise<ConfigEntry | undefined> {
  const command = 'config_entries/get_single';
  let result: unknown;
  try {
    result = await session.send(command, { entry_id: id });
  } catch (error) {
    if (error instanceof HaCommandError && error.haCode === 'not_found') {
      return undefined;
    }
    if (error instanceof HaCommandError && error.haCode === 'unauthorized') {
      throw new AdminRequiredError(
        `Home Assistant refused to read config entry "${id}": it needs an admin token`,
        adminHint(active)
      );
    }
    throw error;
  }
  return parseResult(singleEntry, result, command).config_entry;
}

const entryApi = (id: string, suffix = ''): string =>
  `/api/config/config_entries/entry/${encodeURIComponent(id)}${suffix}`;

const missing = Symbol('missing entry');

/** A 401 after the request means an admin endpoint hit with a lesser token, like configRequest. */
async function entryRequest(
  env: ApplyEnv,
  id: string,
  suffix: string,
  method: 'POST' | 'DELETE'
): Promise<unknown> {
  const { context, active } = env;
  try {
    const result = await getJson(context.fetch, active, entryApi(id, suffix), {
      method,
      onNotFound: () => missing
    });
    if (result === missing) {
      throw new NotFoundError(`integration "${id}" does not exist`);
    }
    return result;
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      await getConfig(context.fetch, active);
      throw new AdminRequiredError(
        `Home Assistant refused the ${method === 'POST' ? 'reload' : 'delete'} request: it needs an admin token`,
        adminHint(active)
      );
    }
    throw error;
  }
}

const stateReason = (entry: ConfigEntry): string =>
  `"${entry.state ?? 'unknown'}"${
    entry.reason === undefined || entry.reason === null ? '' : ` (${entry.reason})`
  }`;

/** What the entry reads as after a request that may have run. */
async function outcomeOf(env: ApplyEnv, id: string): Promise<string> {
  try {
    const entry = await readConfigEntry(env.session!, env.active, id);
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

export const integrationApplyAdapter: KindAdapter = {
  kind: 'integration',
  input: 'delete-only',
  canCreate: false,
  canDelete: true,
  session: 'always',

  checkId() {},

  async readLive(env, id) {
    const entry = await readConfigEntry(env.session!, env.active, id);
    if (entry === undefined) {
      return { absent: true };
    }
    const form = entryForm(entry);
    return { absent: false, form, hash: configHash(form), raw: entry };
  },

  async prepare() {
    throw new UsageError('apply integration only takes --delete');
  },

  async diff({ session }, live) {
    const impact = await impactOf(session!, live.absent ? '' : (live.raw as ConfigEntry).entry_id);
    return {
      entities: { removed: impact.removedEntities },
      devices: { removed: impact.removedDevices, unlinked: impact.unlinkedDevices }
    };
  },

  async deletePreview(_env, live) {
    const entry = live.absent ? undefined : (live.raw as ConfigEntry);
    return { entry: live.absent ? undefined : live.form, subentries: entry?.num_subentries ?? 0 };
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
    const after = await readConfigEntry(env.session!, env.active, id).catch((error: unknown) => {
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
  },

  absentError: (id) => new NotFoundError(`integration "${id}" does not exist`)
};
