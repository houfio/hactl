import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../active.ts';
import {
  backupsFolder,
  configDiff,
  configHash,
  configKinds,
  deleteConfig,
  entityConfigId,
  fetchConfig,
  newBackupId,
  referencesOf,
  sameConfig,
  shaped,
  writeBackup,
  writeConfig,
  type ConfigKind
} from '../config-store.ts';
import { printJson, type HactlContext } from '../context.ts';
import { baseUrl } from '../contexts.ts';
import { ConflictError, HaError, NotFoundError, UsageError } from '../errors.ts';
import { isNotFound } from '../json-file.ts';
import { redactData } from '../redact.ts';
import { compact, states as stateList } from '../resources.ts';
import { openHa } from '../ws.ts';
import { liveReferences, unknownRefs } from './config-refs.ts';
import { parseResult } from './get/read.ts';

interface ApplyFlags {
  readonly file?: string;
  readonly delete?: boolean;
  readonly dryRun?: boolean;
  readonly ifHash?: string;
  readonly allowUnknownRefs?: boolean;
}

const parseKind = (input: string): ConfigKind => {
  if (!(configKinds as readonly string[]).includes(input)) {
    throw new UsageError(`<kind> must be ${configKinds.join(', ')} — not "${input}"`);
  }
  return input as ConfigKind;
};

/** Reads --file (a path, or - for stdin) as a JSON object, else a usage_error before connecting. */
async function readConfigInput(context: HactlContext, file: string): Promise<unknown> {
  let text: string;
  try {
    text =
      file === '-' ? await context.readStdin() : await readFile(resolve(context.cwd, file), 'utf8');
  } catch (exc) {
    throw new UsageError(
      isNotFound(exc)
        ? `file "${file}" does not exist`
        : `cannot read "${file}": ${exc instanceof Error ? exc.message : String(exc)}`
    );
  }
  const source = file === '-' ? 'standard input' : `"${file}"`;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new UsageError(`${source} is not valid JSON; YAML is not accepted`);
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new UsageError(
      `${source} must contain a JSON object, the kind HA stores for this config`
    );
  }
  return body;
}

export const applyCommand = buildCommand<ApplyFlags, [string, string], HactlContext>({
  docs: {
    brief: 'Create, update or delete an editor-managed automation, script or scene',
    fullDescription: `Create, update or delete an editor-managed automation, script or scene

hactl apply uses Home Assistant's editor config API, which needs an admin token.
An HTTP 401 from that API fails with ha_error. It cannot edit YAML-defined
automations, scripts or scenes; \`hactl check\` validates YAML without applying it.
When creating a config, apply checks live entities for the same config ID and
fails with conflict if one already exists without an editor config. --delete on
a missing editor config fails with not_found.

--file <path|-> gives the config as JSON — a single object of the kind HA stores,
e.g. {"trigger": ..., "action": ...} for an automation; - reads standard input.
Anything but a JSON object is a usage_error before connecting; YAML is not accepted.
--delete (instead of --file) removes the config. One of the two is required.

For --file, apply checks literal entity_id, device_id, area_id, floor_id, label_id
and action/service references against live states, registries and services.
It skips Jinja templates and the entity keywords all and none. Outside --dry-run,
the first unknown reference fails with not_found unless you pass --allow-unknown-refs.

With --if-hash <sha256>, use a stored hash from \`hactl get <kind>s <id>\` or a
previous apply. A different hash or missing config fails with conflict without
writing, except --delete on a missing config fails with not_found first. The check
is client-side; it cannot prevent writes racing after the check.

Before replacing or deleting a config, apply saves its raw, unredacted contents in
~/.local/state/hactl/backups/<backupId>.json, or under $XDG_STATE_HOME/hactl/backups.
Backup files are private (mode 0600, subject to the umask) and are never pruned.
If the backup would contain the active token, apply fails with ha_error without
writing either the backup or the config. Backups may contain other secrets.

After a write, the config is read back to verify it matches the input. After a
delete, apply checks the config is gone. Comparisons ignore key order and the
top-level "id", and allow an automation's trigger, condition and action to be
renamed to triggers, conditions and actions. A verification mismatch fails with
ha_error after the write, with a rollback hint if a backup exists.

--dry-run writes nothing and still checks --if-hash. It prints redacted JSON
{operation, kind, id, currentHash, nextHash, diff, issues}. "currentHash" is omitted
if there is no editor config; "nextHash" hashes the submitted JSON and is omitted
for a delete. "diff" lists {path, before, after} with an absent side omitted;
"issues" lists unknown references as {path, kind, reference}. Empty lists are [].
Recognizable secrets and the active token are replaced with REDACTED; review the
output before sharing it.

Success prints JSON {operation, kind, id, hash, backupId, verified: true}.
"operation" is create, update, delete or noop. "hash" is the read-back hash, the
existing hash for noop, or omitted for delete.
"backupId" appears only for update or delete. Except for a dry run or noop, this
changes the instance.

Replace the example IDs with ones from your instance.

  hactl apply automation evening_lights --file automation.json
  hactl apply script nightly_cleanup --file - < script.json
  hactl apply scene movie_night --delete
  hactl apply automation evening_lights --file automation.json --dry-run`
  },
  parameters: {
    flags: {
      file: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'The config as JSON from this file, or - for standard input (YAML is not accepted)',
        placeholder: 'path'
      },
      delete: {
        kind: 'boolean',
        optional: true,
        brief: 'Delete the config instead of writing one; cannot combine with --file'
      },
      dryRun: {
        kind: 'boolean',
        optional: true,
        brief: 'Print the operation, hashes, diff and unknown references without writing'
      },
      ifHash: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Fail conflict unless the stored config still has this hash',
        placeholder: 'sha256'
      },
      allowUnknownRefs: {
        kind: 'boolean',
        optional: true,
        brief: 'Write even when the config contains unknown references'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [
        { brief: 'Config kind: automation, script or scene', placeholder: 'kind', parse: String },
        { brief: 'Config ID to create, update or delete', placeholder: 'id', parse: String }
      ]
    }
  },
  async func(this: HactlContext, flags, kindInput, id) {
    const kind = parseKind(kindInput);
    const deleting = flags.delete === true;
    if (flags.file === undefined && !deleting) {
      throw new UsageError('hactl apply needs --file <path|-> to write, or --delete');
    }
    if (flags.file !== undefined && deleting) {
      throw new UsageError('--file and --delete cannot be combined');
    }
    const body = flags.file === undefined ? undefined : await readConfigInput(this, flags.file);
    const active = await resolveActiveContext(this);
    const { token } = active;
    const current = await fetchConfig(this.fetch, active, kind, id);
    if (deleting && current === null) {
      throw new NotFoundError(`${kind} "${id}" does not exist`);
    }
    if (flags.ifHash !== undefined && (current === null || configHash(current) !== flags.ifHash)) {
      throw new ConflictError(
        current === null
          ? `${kind} "${id}" does not exist, so --if-hash cannot match`
          : `${kind} "${id}" changed since the --if-hash hash was read`,
        current === null
          ? 'Check the config ID, or omit --if-hash if you intend to create a config.'
          : `Review the current config and hash with \`hactl get ${kind}s ${id}\` before retrying.`
      );
    }
    let issues: readonly { path: string; kind: string; id: string }[] = [];
    if (body !== undefined) {
      const session = await openHa(this.connect, active);
      try {
        if (current === null) {
          const states = parseResult(
            stateList,
            await session.send('get_states'),
            'get_states',
            token
          );
          const yaml = states.find(
            (state) =>
              state.entity_id.startsWith(`${kind}.`) &&
              entityConfigId(kind, state.entity_id, state.attributes) === id
          );
          if (yaml !== undefined) {
            throw new ConflictError(
              `${kind} "${id}" is already defined in YAML as ${yaml.entity_id}`,
              'Use a different config ID, or edit the existing definition in YAML.'
            );
          }
        }
        issues = unknownRefs(referencesOf(body), await liveReferences(session, token));
      } finally {
        session.close();
      }
      if (flags.dryRun !== true && issues.length > 0 && flags.allowUnknownRefs !== true) {
        const ref = issues[0]!;
        throw new NotFoundError(
          `${ref.kind} "${ref.id}" referenced at ${ref.path} does not exist`,
          'Pass --allow-unknown-refs to write the config anyway.'
        );
      }
    }
    const operation = deleting
      ? 'delete'
      : current === null
        ? 'create'
        : sameConfig(kind, current, body)
          ? 'noop'
          : 'update';
    if (flags.dryRun === true) {
      printJson(
        this,
        redactData(
          compact({
            operation,
            kind,
            id,
            currentHash: current === null ? undefined : configHash(current),
            nextHash: body === undefined ? undefined : configHash(body),
            diff: configDiff(
              current === null ? {} : shaped(kind, current),
              deleting ? {} : shaped(kind, body)
            ),
            issues: issues.map((issue) =>
              compact({ path: issue.path, kind: issue.kind, reference: issue.id })
            )
          }),
          token
        )
      );
      return;
    }
    if (operation === 'noop') {
      printJson(this, compact({ operation, kind, id, hash: configHash(current), verified: true }));
      return;
    }
    let backupId: string | undefined;
    if (current !== null) {
      if (JSON.stringify(current).includes(token.reveal())) {
        throw new HaError(
          `the stored ${kind} "${id}" contains the active token, so no backup was written`,
          'Remove the token from the config before applying.'
        );
      }
      backupId = newBackupId(this.now());
      await writeBackup(backupsFolder(this), {
        backupId,
        context: active.context.name,
        url: baseUrl(active.context),
        kind,
        id,
        createdAt: this.now().toISOString(),
        config: current
      });
    }
    const rollbackHint =
      backupId === undefined ? undefined : `Restore it with \`hactl rollback ${backupId}\`.`;
    let hash: string | undefined;
    if (deleting) {
      await deleteConfig(this.fetch, active, kind, id);
      if ((await fetchConfig(this.fetch, active, kind, id)) !== null) {
        throw new HaError(`${kind} "${id}" still exists after the delete`, rollbackHint);
      }
    } else {
      await writeConfig(this.fetch, active, kind, id, body);
      const saved = await fetchConfig(this.fetch, active, kind, id);
      if (saved === null || !sameConfig(kind, saved, body)) {
        throw new HaError(`the saved ${kind} "${id}" does not match what was sent`, rollbackHint);
      }
      hash = configHash(saved);
    }
    printJson(this, compact({ operation, kind, id, hash, backupId, verified: true }));
  }
});
