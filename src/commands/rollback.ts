import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../active.ts';
import {
  backupsFolder,
  configDiff,
  configHash,
  fetchConfig,
  readBackup,
  referencesOf,
  sameConfig,
  shaped,
  writeConfig
} from '../config-store.ts';
import { printJson, type HactlContext } from '../context.ts';
import { baseUrl } from '../contexts.ts';
import { HaError, NotFoundError, UsageError } from '../errors.ts';
import { redactData } from '../redact.ts';
import { compact } from '../resources.ts';
import { openHa } from '../ws.ts';
import { liveReferences, unknownRefs } from './config-refs.ts';

interface RollbackFlags {
  readonly dryRun?: boolean;
}

export const rollbackCommand = buildCommand<RollbackFlags, [string], HactlContext>({
  docs: {
    brief: 'Restore an automation, script or scene from an apply backup',
    fullDescription: `Restore an automation, script or scene from an apply backup

Reads the backup that \`hactl apply\` wrote before updating or deleting an editor
config: ~/.local/state/hactl/backups/<backupId>.json, or under
$XDG_STATE_HOME/hactl/backups. The backup's context name and URL must match the
active context, or rollback fails with usage_error before contacting Home Assistant.
A missing backup ID fails with not_found; invalid backup JSON or fields fail with
config_error.

Rollback needs an administrator token for the editor config API; HTTP 401 from that
API fails with ha_error. It overwrites the current config or recreates a deleted one,
without checking for intervening changes or unknown references. This changes the
instance but leaves the original backup in place and does not create a new one.
After writing, the config is read back and compared as with apply. A
mismatch fails with ha_error after the write. Success prints JSON
{operation: "rollback", kind, id, hash, verified: true} with the read-back hash.

--dry-run writes nothing. It prints redacted JSON
{operation, kind, id, currentHash, nextHash, diff, issues}. "currentHash" is omitted
if there is no current config and "nextHash" hashes the backup config. "diff" lists
{path, before, after} with an absent side omitted; "issues" lists unknown references
as {path, kind, reference}. Empty lists are []. Recognizable secrets and the active
token are replaced with REDACTED; review the output before sharing it.

Replace the example IDs with ones from your instance.

  hactl rollback 20260101T120000Z-a1b2c3
  hactl rollback 20260101T120000Z-a1b2c3 --dry-run`
  },
  parameters: {
    flags: {
      dryRun: {
        kind: 'boolean',
        optional: true,
        brief: 'Print the hashes, diff and unknown references without writing'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'Backup ID from hactl apply',
          placeholder: 'backup-id',
          parse: String
        }
      ]
    }
  },
  async func(this: HactlContext, flags, backupId) {
    const active = await resolveActiveContext(this);
    const { token } = active;
    const backup = await readBackup(backupsFolder(this), backupId);
    if (backup === undefined) {
      throw new NotFoundError(`backup "${backupId}" does not exist`);
    }
    const url = baseUrl(active.context);
    if (backup.context !== active.context.name || backup.url !== url) {
      throw new UsageError(
        `backup "${backupId}" requires context "${backup.context}" and the URL recorded in the backup`,
        `Set HACTL_CONTEXT to "${backup.context}" and check that the profile points to the backup URL.`
      );
    }
    const { kind, id, config } = backup;
    if (flags.dryRun === true) {
      const current = await fetchConfig(this.fetch, active, kind, id);
      const session = await openHa(this.connect, active);
      try {
        const issues = unknownRefs(referencesOf(config), await liveReferences(session, token));
        printJson(
          this,
          redactData(
            compact({
              operation: 'rollback',
              kind,
              id,
              currentHash: current === null ? undefined : configHash(current),
              nextHash: configHash(config),
              diff: configDiff(current === null ? {} : shaped(kind, current), shaped(kind, config)),
              issues: issues.map((issue) =>
                compact({ path: issue.path, kind: issue.kind, reference: issue.id })
              )
            }),
            token
          )
        );
      } finally {
        session.close();
      }
      return;
    }
    await writeConfig(this.fetch, active, kind, id, config);
    const saved = await fetchConfig(this.fetch, active, kind, id);
    if (saved === null || !sameConfig(kind, saved, config)) {
      throw new HaError(
        `the restored ${kind} "${id}" does not match the backup`,
        'The backup file is still in the state folder for another rollback.'
      );
    }
    printJson(
      this,
      compact({ operation: 'rollback', kind, id, hash: configHash(saved), verified: true })
    );
  }
});
