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
  UnreachableError
} from '../errors.ts';
import { getConfig, getJson, parseResult, readHa, withHa } from '../ha.ts';
import { redactData, redactText } from '../redact.ts';
import { compact, nullableText } from '../resources.ts';
import { targetFingerprint } from '../snapshot.ts';
import type { HaSession } from '../ws.ts';
import { parseHash, requireDryRunOrHash } from './guard.ts';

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
async function readConfigEntry(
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

interface Impact {
  readonly entry: ConfigEntry;
  readonly removedEntities: readonly string[];
  readonly removedDevices: readonly string[];
  readonly unlinkedDevices: readonly string[];
  readonly hash: string;
}

async function impactOf(session: HaSession, active: ActiveContext, id: string): Promise<Impact> {
  const entry = await readConfigEntry(session, active, id);
  const [entities, devices] = await Promise.all([
    readHa(session, active.token, 'entityRegistry'),
    readHa(session, active.token, 'deviceRegistry')
  ]);
  const removedEntities = entities
    .filter((entity) => entity.config_entry_id === id)
    .map((entity) => entity.entity_id)
    .sort();
  const removedDevices = devices
    .filter((device) => device.config_entries?.length === 1 && device.config_entries[0] === id)
    .map((device) => device.id)
    .sort();
  const unlinkedDevices = devices
    .filter(
      (device) =>
        (device.config_entries?.length ?? 0) > 1 && device.config_entries?.includes(id) === true
    )
    .map((device) => device.id)
    .sort();
  const hash = configHash([
    targetFingerprint(active.context),
    id,
    entry.modified_at,
    entry.state,
    entry.disabled_by ?? null,
    removedEntities,
    removedDevices,
    unlinkedDevices
  ]);
  return { entry, removedEntities, removedDevices, unlinkedDevices, hash };
}

const reloadCommand = buildCommand<{}, [string], HactlContext>({
  docs: {
    brief: 'Reload an integration config entry',
    fullDescription: `Reload an integration config entry

Asks Home Assistant to unload and set up the entry once more, the same
operation as the frontend's reload, for the exact entry ID \`hactl get
integrations\` lists. A missing entry fails not_found. Home Assistant accepts a
reload of an entry it cannot unload or that is disabled without loading it, so
both fail conflict and no request is sent.

Prints { "id", "requireRestart", "state" } when the reread entry is "loaded".
"requireRestart" is Home Assistant's flag that the change fully applies only
after a restart. Any other reread state fails ha_error naming the state and
HA's reason, with nothing on standard output.

Reading the entry and reloading both need an admin token. If the request fails
after it may have been sent, the entry is reread and the outcome reported as
unknown, never resent. Check \`hactl get integrations <id>\` to see where it
landed.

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
    await withHa(
      this,
      async ({ session }) => {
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
        const { require_restart: requireRestart } = parseResult(
          restartBody,
          result,
          command,
          token
        );
        const after = await readConfigEntry(session, active, id);
        if (after.state !== 'loaded') {
          throw new HaError(`the reload of "${id}" left the entry in state ${stateReason(after)}`);
        }
        printJson(this, { id, requireRestart, state: after.state });
      },
      active
    );
  }
});

interface DeleteFlags {
  readonly dryRun?: boolean;
  readonly ifHash?: string;
}

const deleteCommand = buildCommand<DeleteFlags, [string], HactlContext>({
  docs: {
    brief: 'Remove a config entry after reviewing its impact',
    fullDescription: `Remove a config entry after reviewing its impact

Removes the exact entry \`hactl get integrations\` lists as <entry-id>. Exactly
one of --dry-run and --if-hash <sha256> is required. A missing entry fails
not_found.

--dry-run only reads, but still needs an admin token since Home Assistant
guards the entry read too. It prints
{ "entry": { "id", "domain", "title", "state", "disabledBy", "source" },
"subentries", "entities": { "removed": [...] }, "devices": { "removed": [...],
"unlinked": [...] }, "hash" }: the redacted entry metadata, its subentry count,
and the impact predicted from the registries. Entities the entry owns are
removed. A device it is the only entry of is removed, a shared device only
unlinked.

--if-hash <sha256> repeats the preview right before deleting and fails conflict
when its hash differs, so what gets deleted is always the reviewed impact. On
success prints { "id", "requireRestart", "verified": true } after checking the
entry is gone. "requireRestart" is Home Assistant's flag that the removal fully
applies only after a restart. If the delete fails after it may have been sent,
the entry is reread and the outcome reported as unknown, never resent.

The preview covers only the registries: references to the entry's entities in
automations, scripts and dashboards are neither listed nor updated. A removed
entry cannot be restored: \`hactl rollback\` covers only apply backups. The
removal needs an admin token. Recognizable secrets print as REDACTED. Others
may not.

  hactl integration delete 01JGFNKZ2GMEHB2BFZ2FAEXAMPLE --dry-run
  hactl integration delete 01JGFNKZ2GMEHB2BFZ2FAEXAMPLE --if-hash 9f86d081884c7d659a2feaa0c55ad015`
  },
  parameters: {
    flags: {
      dryRun: {
        kind: 'boolean',
        optional: true,
        brief: 'Print the predicted impact and approval hash without deleting'
      },
      ifHash: {
        kind: 'parsed',
        parse: parseHash,
        optional: true,
        brief: 'Approve deletion with the hash a --dry-run printed',
        placeholder: 'sha256'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [{ brief: 'Config entry ID to remove', placeholder: 'entry-id', parse: String }]
    }
  },
  async func(this: HactlContext, flags, id) {
    requireDryRunOrHash(flags);
    const active = await resolveActiveContext(this);
    const { token } = active;
    await withHa(
      this,
      async ({ session }) => {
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
                entities: { removed: impact.removedEntities },
                devices: {
                  removed: impact.removedDevices,
                  unlinked: impact.unlinkedDevices
                },
                hash: impact.hash
              }),
              token
            )
          );
          return;
        }
        if (impact.hash !== (flags.ifHash as string)) {
          throw new ConflictError(
            `the impact of deleting "${id}" changed since the --if-hash hash was made`,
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
      },
      active
    );
  }
});

export const integrationRoutes = buildRouteMap<'reload' | 'delete', HactlContext>({
  routes: { reload: reloadCommand, delete: deleteCommand },
  docs: {
    brief: 'Reload or remove config entries',
    fullDescription: `Reload or remove config entries

Acts on one config entry: an exact entry ID \`hactl get integrations\` lists,
unlike that command's read-only list. \`integration reload\` asks Home Assistant
to reload an entry. \`integration delete\` removes one, or only previews its
impact with --dry-run. Both need an admin token: Home Assistant guards reading
the entry as well as the change, so even --dry-run takes one. See each command's
--help.`
  }
});
