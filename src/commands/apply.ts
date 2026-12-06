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

hactl apply manages the configs Home Assistant's UI editors store: GET/POST/DELETE
/api/config/<kind>/config/<id>, which needs an admin token — a refused token fails
ha_error. It cannot see YAML-defined automations, scripts or scenes (\`hactl check\`
validates those instead): \`hactl get <kind>s\` lists them without a hash. An id already
defined in YAML is refused with conflict — apply never shadows it — and --delete on
such an id fails not_found. Only where HA itself refuses a write does apply add a
hint about editor-managed versus YAML configs.

--file <path|-> gives the config as JSON — a single object of the kind HA stores,
e.g. {"trigger": ..., "action": ...} for an automation; - reads standard input.
Anything but a JSON object is a usage_error before connecting; YAML is not accepted.
--delete (instead of --file) removes the config. One of the two is required.

Before writing, every literal entity_id, device_id, area_id, floor_id, label_id and
action/service the config names is checked against the live registries; Jinja
templates are skipped. Unknown references fail not_found unless --allow-unknown-refs.

--if-hash <sha256> is optimistic concurrency: the value a previous \`hactl get\` or
apply printed. If the stored config's hash differs — or nothing exists — apply fails
conflict and writes nothing. The check is client-side, so a change landing between
the read and the write still wins the race.

An existing config is backed up before it is replaced or deleted:
~/.local/state/hactl/backups/<backupId>.json (XDG_STATE_HOME overrides the folder).
Backups are never pruned. A backup storing the raw config is refused when it would
contain the active token.
After writing, the config is read back and compared, allowing for how Home
Assistant stores it: an added "id" for automations and scenes, and an
automation's trigger, condition and action renamed to triggers, conditions and
actions. Any other difference fails ha_error naming the backup to roll back with.
A config already identical prints {"operation": "noop", "hash", "verified": true}
without writing.

--dry-run prints {operation, currentHash, nextHash, diff, issues} — what would
change and unknown references — and writes nothing, no backup either; it still
checks --if-hash.

Success prints {operation, kind, id, hash, backupId, verified: true}; hash is the
read-back hash. This changes the instance.

Replace the example IDs with ones from your instance.

  hactl apply automation evening_lights --file automation.json
  hactl apply script nightly_cleanup --file - --if-hash 9f2c... < script.json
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
        placeholder: 'path|-'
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
        brief: 'Write even when the config references entities or services that do not exist'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [
        { brief: 'automation | script | scene', placeholder: 'kind', parse: String },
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
        `Read the current hash with \`hactl get ${kind}s ${id}\` and retry.`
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
              'hactl apply manages editor-managed configs only; writing would create a second definition with the same id.'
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
