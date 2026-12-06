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
    brief: 'Restore the automation, script or scene a `hactl apply` backup holds',
    fullDescription: `Restore the automation, script or scene a \`hactl apply\` backup holds

hactl rollback reads the backup hactl apply wrote before changing or deleting an
editor-managed config — ~/.local/state/hactl/backups/<backupId>.json
(XDG_STATE_HOME overrides the folder; backups are never pruned) — and POSTs that
config back to /api/config/<kind>/config/<id>, which also recreates a deleted
config and needs an admin token — a refused token fails ha_error. The backup's
context name and URL must match the active context, else rollback is a usage_error
before any network call; a missing backup id fails not_found. It writes no new
backup and leaves the backup file in place.

After writing, the config is read back and compared with the backup's; a mismatch
fails ha_error and the backup file is kept for another try. Success prints
{operation: "rollback", kind, id, hash, verified: true} with the read-back hash.

--dry-run prints {operation, kind, id, currentHash, nextHash, diff, issues} — what
restoring would change and which literal references no longer exist — and writes
nothing. This changes the instance.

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
          brief: 'Backup ID an apply printed, e.g. <yyyyMMddTHHmmssZ>-<hex>',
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
        `backup "${backupId}" is for context "${backup.context}" at ${backup.url}`,
        `The active context is "${active.context.name}" at ${url}; select it with \`hactl ctx use\` to restore.`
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
