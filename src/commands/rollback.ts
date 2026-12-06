import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../active.ts';
import {
  backupsFolder,
  comparableConfigs,
  configDiff,
  configHash,
  readBackup,
  readEditorConfig,
  referencesOf,
  sameConfig,
  writeConfig
} from '../config-store.ts';
import { printJson, type HactlContext } from '../context.ts';
import { baseUrl } from '../contexts.ts';
import { ConflictError, HaError, NotFoundError, UsageError } from '../errors.ts';
import { redactData } from '../redact.ts';
import { compact } from '../resources.ts';
import { openHa } from '../ws.ts';
import { liveReferences, rejectYamlCollision, unknownRefs } from './config-refs.ts';

interface RollbackFlags {
  readonly dryRun?: boolean;
  readonly ifHash?: string;
  readonly ifAbsent?: boolean;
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
API fails with ha_error if the token lacks admin access. A restore requires exactly
one of --if-hash <sha256> (match the reviewed currentHash) or --if-absent
(recreate a confirmed missing editor config). Neither flag can be used with
--dry-run. Rollback checks the expectation immediately before writing. A mismatch
or a conflicting YAML-defined ID fails with conflict without writing. An
unavailable editor read is an error, not absence. The check is client-side and
cannot prevent a change racing after the check.

Rollback does not block on unknown references. It changes the instance but leaves
the original backup in place and does not create a new one.
After writing, the config is read back and compared as with apply. A
mismatch fails with ha_error after the write. Success prints JSON
{operation: "rollback", kind, id, hash, verified: true} with the read-back hash.

--dry-run writes nothing. It prints redacted JSON
{operation, kind, id, currentHash, currentAbsent, nextHash, diff, issues}.
"currentHash" is the exact canonical hash of the stored config. If the editor API
confirms the config is missing, the preview shows "currentAbsent": true instead.
An unavailable read fails rather than previewing a missing config.
"nextHash" hashes the backup config. "diff" lists changes as
{path, before, after} with an absent side omitted; "issues" lists unknown references
as {path, kind, reference}. Empty lists are []. Recognizable secrets and the active
token are replaced with REDACTED, even if both sides of a change were redacted.
Review the output before sharing it.

Replace the example ID and <sha256> with values from your instance and preview.

  hactl rollback 20260101T120000Z-a1b2c3 --dry-run
  hactl rollback 20260101T120000Z-a1b2c3 --if-hash <sha256>
  hactl rollback 20260101T120000Z-a1b2c3 --if-absent`
  },
  parameters: {
    flags: {
      dryRun: {
        kind: 'boolean',
        optional: true,
        brief: 'Print the live hash or confirmed absence, diff and unknown references'
      },
      ifHash: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Restore only if the live config has this canonical hash',
        placeholder: 'sha256'
      },
      ifAbsent: {
        kind: 'boolean',
        optional: true,
        brief: 'Restore only if the editor config is confirmed absent'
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
    const { dryRun, ifHash, ifAbsent } = flags;
    if (dryRun === true && (ifHash !== undefined || ifAbsent === true)) {
      throw new UsageError('--dry-run cannot be combined with --if-hash or --if-absent');
    }
    if (dryRun !== true && (ifHash !== undefined) === (ifAbsent === true)) {
      throw new UsageError(
        'hactl rollback requires exactly one of --if-hash <sha256> or --if-absent'
      );
    }
    if (ifHash !== undefined && !/^[a-f0-9]{64}$/i.test(ifHash)) {
      throw new UsageError('--if-hash must be a 64-digit hexadecimal SHA-256 hash');
    }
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
    const readCurrent = () => readEditorConfig(this.fetch, active, kind, id);
    if (dryRun === true) {
      const current = await readCurrent();
      const session = await openHa(this.connect, active);
      try {
        const issues = unknownRefs(referencesOf(config), await liveReferences(session, token));
        const [before, after] = comparableConfigs(kind, current ?? {}, config);
        printJson(
          this,
          redactData(
            compact({
              operation: 'rollback',
              kind,
              id,
              currentHash: current === null ? undefined : configHash(current),
              currentAbsent: current === null ? true : undefined,
              nextHash: configHash(config),
              diff: configDiff(before, after, token),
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
    const previewHint = `Review the live config with \`hactl rollback ${backupId} --dry-run\` before retrying.`;
    const requireAbsent = async () => {
      if ((await readCurrent()) !== null) {
        throw new ConflictError(`${kind} "${id}" exists, so --if-absent cannot match`, previewHint);
      }
    };
    if (ifHash === undefined) {
      await requireAbsent();
      const session = await openHa(this.connect, active);
      try {
        await rejectYamlCollision(session, token, kind, id);
      } finally {
        session.close();
      }
      await requireAbsent();
    } else {
      const current = await readCurrent();
      if (current === null || configHash(current) !== ifHash.toLowerCase()) {
        throw new ConflictError(
          current === null
            ? `${kind} "${id}" does not exist, so --if-hash cannot match`
            : `${kind} "${id}" changed since the --if-hash hash was read`,
          previewHint
        );
      }
    }
    await writeConfig(this.fetch, active, kind, id, config);
    const saved = await readCurrent();
    if (saved === null || !sameConfig(kind, saved, config)) {
      throw new HaError(
        `the restored ${kind} "${id}" does not match the backup`,
        `The backup file is still in the state folder. ${previewHint}`
      );
    }
    printJson(
      this,
      compact({ operation: 'rollback', kind, id, hash: configHash(saved), verified: true })
    );
  }
});
