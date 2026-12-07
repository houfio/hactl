import { buildCommand, buildRouteMap } from '@stricli/core';
import { type } from 'arktype';
import { resolveActiveContext, type ActiveContext } from '../active.ts';
import { configHash } from '../config-store.ts';
import { printJson, type HactlContext } from '../context.ts';
import {
  AdminRequiredError,
  ConflictError,
  HaCommandError,
  HaError,
  NotFoundError,
  TimeoutError,
  UnauthorizedError,
  UnreachableError,
  UsageError
} from '../errors.ts';
import { getConfig, getJson } from '../ha.ts';
import type { Schema } from '../json-file.ts';
import { redactData, redactText } from '../redact.ts';
import { compact, deviceRegistry, entityRegistry } from '../resources.ts';
import { targetFingerprint } from '../snapshot.ts';
import { openHa, type HaSession } from '../ws.ts';
import { parseResult } from './get/read.ts';

const nullableText = 'string | null';

/** Only the fields hactl reads; HA adds fields over time, so the rest is ignored. */
const configEntry = type({
  entry_id: 'string',
  domain: 'string',
  'title?': 'string',
  'source?': 'string',
  'state?': 'string',
  'reason?': nullableText,
  'supports_unload?': 'boolean | null',
  'disabled_by?': nullableText,
  'num_subentries?': 'number',
  'modified_at?': 'number'
});
type ConfigEntry = typeof configEntry.infer;

const singleEntry = type({ config_entry: configEntry });

const restartBody = type({ require_restart: 'boolean' });

export const adminHint = (active: ActiveContext): string =>
  active.source === 'env'
    ? 'Set HACTL_TOKEN to a long-lived access token from a Home Assistant administrator.'
    : `Store an admin token with \`hactl ctx token-set ${active.context.name}\`.`;

/** HA's own not_found is the only evidence of a missing entry; anything else is a failure. */
export async function readConfigEntry(
  session: HaSession,
  active: ActiveContext,
  id: string
): Promise<ConfigEntry> {
  const command = 'config_entries/get_single';
  let result: unknown;
  try {
    result = await session.send(command, { entry_id: id });
  } catch (error) {
    if (error instanceof HaCommandError && error.haCode === 'not_found') {
      throw new NotFoundError(`integration "${id}" does not exist`);
    }
    if (error instanceof HaCommandError && error.haCode === 'unauthorized') {
      throw new AdminRequiredError(
        `Home Assistant refused to read config entry "${id}": it needs an admin token`,
        adminHint(active)
      );
    }
    throw error;
  }
  return parseResult(singleEntry, result, command, active.token).config_entry;
}

const entryApi = (id: string, suffix = ''): string =>
  `/api/config/config_entries/entry/${encodeURIComponent(id)}${suffix}`;

const missing = Symbol('missing entry');

/** A 401 after the request means an admin endpoint hit with a lesser token, like configRequest. */
async function entryRequest(
  fetchFn: typeof fetch,
  active: ActiveContext,
  id: string,
  suffix: string,
  method: 'POST' | 'DELETE'
): Promise<unknown> {
  try {
    const result = await getJson(fetchFn, active, entryApi(id, suffix), {
      method,
      onNotFound: () => missing
    });
    if (result === missing) {
      throw new NotFoundError(`integration "${id}" does not exist`);
    }
    return result;
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      await getConfig(fetchFn, active);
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
async function outcomeOf(session: HaSession, active: ActiveContext, id: string): Promise<string> {
  try {
    const entry = await readConfigEntry(session, active, id);
    return `the entry now reads as state ${stateReason(entry)}`;
  } catch (error) {
    return error instanceof NotFoundError
      ? 'the entry no longer exists'
      : 'the entry could not be reread';
  }
}

const hashPattern = /^[a-f0-9]{64}$/i;

interface Impact {
  readonly entry: ConfigEntry;
  readonly removedEntities: readonly string[] | undefined;
  readonly removedDevices: readonly string[] | undefined;
  readonly unlinkedDevices: readonly string[] | undefined;
  readonly unavailable: readonly ('entities' | 'devices')[];
  readonly hash: string | undefined;
}

/**
 * Predicted removal impact from the registries: entities the entry owns, devices it is
 * the only entry of, and devices it is merely linked to. No hash while a registry is unreadable.
 */
async function impactOf(session: HaSession, active: ActiveContext, id: string): Promise<Impact> {
  const entry = await readConfigEntry(session, active, id);
  const readRegistry = async <T>(command: string, schema: Schema<T>): Promise<T | undefined> => {
    try {
      return parseResult(schema, await session.send(command), command, active.token);
    } catch (error) {
      if (error instanceof HaCommandError) {
        return undefined;
      }
      throw error;
    }
  };
  const [entities, devices] = await Promise.all([
    readRegistry('config/entity_registry/list', entityRegistry),
    readRegistry('config/device_registry/list', deviceRegistry)
  ]);
  const byId = (item: { readonly id?: string; readonly entity_id?: string }): string =>
    (item.id ?? item.entity_id) as string;
  const removedEntities = entities
    ?.filter((entity) => entity.config_entry_id === id)
    .map((entity) => entity.entity_id)
    .sort();
  const removedDevices = devices
    ?.filter((device) => device.config_entries?.length === 1 && device.config_entries[0] === id)
    .map(byId)
    .sort();
  const unlinkedDevices = devices
    ?.filter(
      (device) =>
        (device.config_entries?.length ?? 0) > 1 && device.config_entries?.includes(id) === true
    )
    .map(byId)
    .sort();
  const unavailable = [
    ...(entities === undefined ? (['entities'] as const) : []),
    ...(devices === undefined ? (['devices'] as const) : [])
  ];
  const hash =
    unavailable.length === 0
      ? configHash([
          targetFingerprint(active.context),
          id,
          entry.modified_at,
          entry.state,
          entry.disabled_by ?? null,
          removedEntities,
          removedDevices,
          unlinkedDevices
        ])
      : undefined;
  return { entry, removedEntities, removedDevices, unlinkedDevices, unavailable, hash };
}

const reloadCommand = buildCommand<{}, [string], HactlContext>({
  docs: {
    brief: 'Reload an integration config entry',
    fullDescription: `Reload an integration config entry

Asks Home Assistant to unload and set the entry up once more — the
same operation as the frontend's reload — for the exact entry ID \`hactl get integrations\` lists.
A missing entry fails with not_found. Home Assistant accepts a reload of an entry
it cannot unload or that is disabled without actually loading it (the first waits
for a restart, the second does nothing), so both fail with conflict and no reload
request is sent.

Prints { "id", "requireRestart", "state" } when the reread entry is "loaded".
"requireRestart" is Home Assistant's flag that the change fully applies only
after a restart. An entry that rereads as any other state fails with ha_error
naming the state and HA's reason, with nothing on standard output.

Reading the entry and reloading it both need an admin token. If the request
fails after it may have been sent, the entry is reread, the outcome reported as
unknown and the request never resent — check \`hactl get integrations <id>\` to
see where it landed.

Replace the example entry ID with one from your instance.

  hactl integration reload 01JGFNKZ2GMEHB2BFZ2FAEXAMPLE`
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [{ brief: 'Config entry ID to reload', placeholder: 'entry-id', parse: String }]
    }
  },
  async func(this: HactlContext, _flags, id) {
    const active = await resolveActiveContext(this);
    const { token } = active;
    const session = await openHa(this.connect, active);
    try {
      const entry = await readConfigEntry(session, active, id);
      if (entry.supports_unload === false) {
        throw new ConflictError(
          `integration "${id}" cannot be reloaded: Home Assistant reports it does not support unloading`,
          'Only a Home Assistant restart reloads it.'
        );
      }
      if ((entry.disabled_by ?? null) !== null) {
        throw new ConflictError(
          `integration "${id}" cannot be reloaded: it is disabled by ${entry.disabled_by}`,
          'Enable it in Home Assistant first.'
        );
      }
      const command = `POST ${entryApi(id, '/reload')}`;
      let result: unknown;
      try {
        result = await entryRequest(this.fetch, active, id, '/reload', 'POST');
      } catch (error) {
        if (error instanceof UnreachableError || error instanceof TimeoutError) {
          throw new HaError(
            `the reload request for "${id}" may have reached Home Assistant: the outcome is unknown (${await outcomeOf(session, active, id)})`
          );
        }
        throw error;
      }
      const { require_restart: requireRestart } = parseResult(restartBody, result, command, token);
      const after = await readConfigEntry(session, active, id);
      if (after.state !== 'loaded') {
        throw new HaError(`the reload of "${id}" left the entry in state ${stateReason(after)}`);
      }
      printJson(this, { id, requireRestart, state: after.state });
    } finally {
      session.close();
    }
  }
});

interface DeleteFlags {
  readonly dryRun?: boolean;
  readonly approve?: string;
}

const deleteCommand = buildCommand<DeleteFlags, [string], HactlContext>({
  docs: {
    brief: 'Remove a config entry after reviewing its impact',
    fullDescription: `Remove a config entry after reviewing its impact

Removes the exact entry \`hactl get integrations\` lists as <entry-id>, after an
impact preview guards it. Exactly one of --dry-run and --approve <hash> is
required; a missing entry fails with not_found.

--dry-run only reads, but even it needs an admin token: Home Assistant guards
the entry read, not just the removal. It prints
{ "entry": { "id", "domain", "title", "state", "disabledBy", "source" },
"subentries", "entities": { "removed": [...] }, "devices": { "removed": [...],
"unlinked": [...] }, "hash" }: the redacted entry metadata and its subentry
count, plus the impact predicted from the entity and device registries —
entities the entry owns are removed, a device it is the only entry of is
removed, and a device shared with other entries is only unlinked. If a registry
cannot be read, "unavailable" names it and no "hash" is given.

--approve <hash> repeats the preview right before deleting and fails with
conflict when its hash differs, or ha_error if a registry cannot be read, so
what gets deleted is always the reviewed impact. On success it prints
{ "id", "requireRestart", "verified": true } after checking the entry is gone;
"requireRestart" is Home Assistant's flag that the removal fully applies only
after a restart. If the delete request fails after it may have been sent, the
entry is reread, the outcome reported as unknown and the request never resent.

The preview covers only the registries: references to the entry's entities in
automations, scripts and dashboards are neither listed nor updated, and a
removed entry cannot be restored — \`hactl rollback\` only covers editor-managed
automation, script and scene configs. The removal itself needs an admin token
too. Credentials are printed as REDACTED; a secret without a recognizable name
or shape cannot be caught.

Replace the example entry ID and <hash> with values from your instance and preview.

  hactl integration delete 01JGFNKZ2GMEHB2BFZ2FAEXAMPLE --dry-run
  hactl integration delete 01JGFNKZ2GMEHB2BFZ2FAEXAMPLE --approve <hash>`
  },
  parameters: {
    flags: {
      dryRun: {
        kind: 'boolean',
        optional: true,
        brief: 'Print the predicted impact and approval hash without deleting'
      },
      approve: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Approve deletion with the hash a --dry-run printed',
        placeholder: 'hash'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [{ brief: 'Config entry ID to remove', placeholder: 'entry-id', parse: String }]
    }
  },
  async func(this: HactlContext, flags, id) {
    if ((flags.dryRun === true) === (flags.approve !== undefined)) {
      throw new UsageError(
        'hactl integration delete requires exactly one of --dry-run or --approve <hash>'
      );
    }
    if (flags.approve !== undefined && !hashPattern.test(flags.approve)) {
      throw new UsageError('--approve must be a 64-digit hexadecimal SHA-256 hash');
    }
    const active = await resolveActiveContext(this);
    const { token } = active;
    const session = await openHa(this.connect, active);
    try {
      const impact = await impactOf(session, active, id);
      if (flags.dryRun === true) {
        const { entry } = impact;
        printJson(
          this,
          redactData(
            compact({
              entry: compact({
                id: entry.entry_id,
                domain: entry.domain,
                title: entry.title,
                state: entry.state,
                disabledBy: entry.disabled_by ?? undefined,
                source: entry.source
              }),
              subentries: entry.num_subentries ?? 0,
              entities:
                impact.removedEntities === undefined
                  ? undefined
                  : { removed: impact.removedEntities },
              devices:
                impact.removedDevices === undefined || impact.unlinkedDevices === undefined
                  ? undefined
                  : { removed: impact.removedDevices, unlinked: impact.unlinkedDevices },
              hash: impact.hash,
              unavailable: impact.unavailable.length === 0 ? undefined : impact.unavailable
            }),
            token
          )
        );
        return;
      }
      if (impact.hash === undefined) {
        throw new HaError(
          `the ${impact.unavailable.join(' and ')} registry could not be read, so the impact of deleting "${id}" cannot be checked`
        );
      }
      if (impact.hash !== (flags.approve as string).toLowerCase()) {
        throw new ConflictError(
          `the impact of deleting "${id}" changed since the --approve hash was made`,
          `Preview it again with \`hactl integration delete ${id} --dry-run\`.`
        );
      }
      let result: unknown;
      try {
        result = await entryRequest(this.fetch, active, id, '', 'DELETE');
      } catch (error) {
        if (error instanceof UnreachableError || error instanceof TimeoutError) {
          throw new HaError(
            `the delete request for "${id}" may have reached Home Assistant: the outcome is unknown (${await outcomeOf(session, active, id)})`
          );
        }
        throw error;
      }
      const { require_restart: requireRestart } = parseResult(
        restartBody,
        result,
        `DELETE ${entryApi(id)}`,
        token
      );
      const stillThere = await readConfigEntry(session, active, id).then(
        () => true,
        (error: unknown) => {
          if (error instanceof NotFoundError) {
            return false;
          }
          throw new HaError(
            `cannot verify the removal of "${id}": ${
              error instanceof Error ? redactText(error.message, token) : String(error)
            }`
          );
        }
      );
      if (stillThere) {
        throw new HaError(
          `Home Assistant accepted the removal of "${id}", but the entry still exists`
        );
      }
      printJson(this, { id, requireRestart, verified: true });
    } finally {
      session.close();
    }
  }
});

export const integrationRoutes = buildRouteMap<'reload' | 'delete', HactlContext>({
  routes: { reload: reloadCommand, delete: deleteCommand },
  docs: {
    brief: 'Reload or remove config entries',
    fullDescription: `Reload or remove config entries

Acts on one config entry — an exact entry ID \`hactl get integrations\` lists,
unlike that command's read-only list. \`integration reload\` asks Home Assistant
to reload an entry; \`integration delete\` removes one, or only previews its
impact with --dry-run. Both need an admin token: Home Assistant guards reading
the entry as well as the change, so even --dry-run takes one. See each command's
--help.`
  }
});
