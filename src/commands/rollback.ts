import { isDeepStrictEqual } from 'node:util';
import { buildCommand } from '@stricli/core';
import { resolveActiveContext, type ActiveContext } from '../active.ts';
import {
  componentScope,
  manifestHash,
  pushComponent,
  remoteManifest,
  requireVerified,
  type ComponentFile,
  type PresentManifest
} from '../components.ts';
import {
  backupsFolder,
  comparableConfigs,
  configDiff,
  configHash,
  persistEditorConfig,
  readBackup,
  readEditorConfig,
  referencesOf,
  sameConfig,
  type ComponentBackup
} from '../config-store.ts';
import { printJson, type HactlContext } from '../context.ts';
import { baseUrl } from '../contexts.ts';
import { dashboardAdapter } from '../dashboards.ts';
import { HaError, NotFoundError, UsageError } from '../errors.ts';
import { withHa } from '../ha.ts';
import { helperAdapter } from '../helpers.ts';
import { redactData } from '../redact.ts';
import { compact } from '../resources.ts';
import { rollbackStorage } from '../storage-items.ts';
import { sha256 } from '../util.ts';
import { liveReferences, rejectYamlCollision, unknownRefs } from './config-refs.ts';
import { checkLiveGuard, issueList, parseHash } from './guard.ts';

interface RollbackFlags {
  readonly dryRun?: boolean;
  readonly ifHash?: string;
  readonly ifAbsent?: boolean;
}

async function rollbackComponent(
  context: HactlContext,
  active: ActiveContext,
  backup: ComponentBackup,
  flags: RollbackFlags
): Promise<void> {
  if (flags.ifAbsent === true) {
    throw new UsageError(
      'component rollback requires --if-hash <sha256>. --if-absent is not supported for components'
    );
  }
  const domain = backup.id;
  const { token } = active;
  const scope = componentScope(active.context, domain);
  if (backup.ssh !== scope.target || !isDeepStrictEqual(backup.install, scope.install)) {
    throw new UsageError(
      `backup "${backup.backupId}" requires SSH target "${backup.ssh}" and its recorded install`,
      `Set the SSH target with \`hactl ctx set ${active.context.name} --ssh ${backup.ssh}\`.`
    );
  }
  const files = backup.files.map((file) => ({
    path: file.path,
    bytes: Buffer.from(file.base64, 'base64')
  }));
  const live = await remoteManifest(context.ssh, scope, domain, token);
  const desiredFiles = new Map<string, ComponentFile>(
    (live.absent ? [] : live.files).map((file) => [file.path, file] as [string, ComponentFile])
  );
  const restore: string[] = [];
  let unchanged = 0;
  for (const { path, bytes } of files) {
    const hash = sha256(bytes);
    if (desiredFiles.get(path)?.sha256 === hash) {
      unchanged += 1;
    } else {
      restore.push(path);
      desiredFiles.set(path, { path, size: bytes.length, sha256: hash });
    }
  }
  const desiredList = [...desiredFiles.values()];
  const desired: PresentManifest = {
    absent: false,
    hash: manifestHash(desiredList),
    files: desiredList
  };
  if (flags.dryRun === true) {
    printJson(
      context,
      redactData(
        compact({
          kind: 'custom-component',
          id: domain,
          currentHash: live.absent ? undefined : live.hash,
          currentAbsent: live.absent ? true : undefined,
          restore,
          unchanged
        }),
        token
      )
    );
    return;
  }
  const previewHint = `Review the live component with \`hactl rollback ${backup.backupId} --dry-run\` before retrying.`;
  const liveHash = live.absent ? null : live.hash;
  checkLiveGuard(liveHash, flags, {
    name: `component "${domain}"`,
    absent: 'is not present',
    present: 'is already present',
    hint: previewHint
  });
  if (restore.length === 0) {
    printJson(context, {
      kind: 'custom-component',
      id: domain,
      hash: liveHash as string,
      restored: [],
      restartRequired: false
    });
    return;
  }
  const backupBytes = new Map(files.map((file) => [file.path, file.bytes]));
  const result = await pushComponent({
    ssh: context.ssh,
    scope,
    domain,
    token,
    desired,
    bytes: async () =>
      new Map(restore.map((path) => [path, backupBytes.get(path)!] as [string, Buffer])),
    live,
    expected: flags.ifHash!,
    now: context.now(),
    unverifiedHint: 'Inspect the live component before retrying. It may be partially updated.'
  });
  const verified = requireVerified(result, previewHint);
  printJson(
    context,
    redactData(
      {
        kind: 'custom-component',
        id: domain,
        hash: verified.hash,
        restored: [...verified.added, ...verified.changed],
        restartRequired: true
      },
      token
    )
  );
}

const storageAdapters = {
  dashboard: dashboardAdapter,
  helper: helperAdapter
} as const;

export const rollbackCommand = buildCommand<RollbackFlags, [string], HactlContext>({
  docs: {
    brief: 'Restore an automation, script, scene, dashboard, helper or component from a backup',
    fullDescription: `Restore an automation, script, scene, dashboard, helper or component from a backup

Reads a backup that \`hactl apply\` or \`hactl components push\` wrote as private
recovery data in $XDG_STATE_HOME/hactl/backups/<backupId>.json (default
~/.local/state/hactl/backups). The backup's context name and normalized URL
must match the active context, and for a component its SSH target and install
too, or rollback fails usage_error before contacting Home Assistant. A missing
backup ID fails not_found. Invalid backup JSON or fields fail config_error.

An admin token is required, with an authorization refusal failing ha_error.
- Automation, script and scene: exactly one of --if-hash <sha256> (match the
  reviewed currentHash) or --if-absent (recreate a confirmed missing editor
  config). Neither combines with --dry-run.
- Dashboard and helper: --if-hash restores the recorded state exactly — a
  dashboard's metadata and body, a null body cleared, a helper's stored
  settings. --if-absent recreates a deleted dashboard or helper with its id.
  YAML-mode dashboards fail conflict, recovery mode ha_error, and a
  YAML-defined helper fails conflict. Rollback does not restore entity
  registry settings such as hidden state or labels. Dashboard backups written
  before the whole-dashboard layout fail usage_error.
- Custom component: --if-hash of the live manifest only, and the domain must be
  in the context's component allowlist. The backup's files — including files a
  push removed with --remove-missing — are laid back over the live tree without
  removing any, pushed over SSH with the hash rechecked
  remotely and verified by read-back. Success prints
  {kind, id, hash, restored, restartRequired: true}.
The expectation is rechecked immediately before writing. A mismatch or a
conflicting YAML-defined ID fails conflict without writing. An unavailable read
is an error, not absence. The check is client-side and cannot prevent a change
racing after it.

Rollback does not block on unknown references. The original backup stays in
place and no new one is created. After writing, the config or dashboard body is
read back and compared as with apply (for dashboards, persistence, not what the
frontend renders). A mismatch fails ha_error after the write. Success prints
{operation: "rollback", kind, id, hash, verified: true} with the read-back
hash.

--dry-run writes nothing. For a component backup it prints redacted JSON
{kind, id, currentHash | currentAbsent: true, restore, unchanged}: the live
manifest hash, the backup paths differing from live, and the count matching.
For other backups it prints
{operation, kind, id, currentHash, currentAbsent, nextHash, diff, issues}.
"currentHash" is the canonical hash of the stored config, dashboard or helper,
and "currentAbsent": true appears for a confirmed missing target. An
unavailable read fails rather than previewing absence. "nextHash" hashes the
backup config. "diff" lists changes as {path, before, after} with an absent
side omitted. "issues" lists unknown references as {path, kind, reference}
for editor configs; dashboards and helpers omit it. Empty lists are [].

Recognizable secrets print as REDACTED. Others may not.

  hactl rollback 20260101T120000Z-a1b2c3 --dry-run
  hactl rollback 20260101T120000Z-a1b2c3 --if-hash 9f86d081884c7d659a2feaa0c55ad015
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
        parse: parseHash,
        optional: true,
        brief:
          'Restore only if the live config, dashboard body or component manifest has this hash',
        placeholder: 'sha256'
      },
      ifAbsent: {
        kind: 'boolean',
        optional: true,
        brief:
          'Restore only if the target is confirmed absent, recreating a deleted dashboard or helper'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'Backup ID from hactl apply or hactl components push',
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
    const active = await resolveActiveContext(this);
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
    if (backup.kind === 'dashboard' || backup.kind === 'helper') {
      if ((backup as { version?: unknown }).version !== 2) {
        throw new UsageError(
          `backup "${backupId}" uses the old body-only dashboard layout`,
          'New dashboard backups cover the metadata and body; recreate the dashboard from your sources instead.'
        );
      }
      await rollbackStorage(
        this,
        active,
        flags,
        storageAdapters[backup.kind],
        backupId,
        backup.id,
        backup.config
      );
      return;
    }
    if (backup.kind === 'custom-component') {
      await rollbackComponent(this, active, backup, flags);
      return;
    }
    const { kind, id, config } = backup;
    const readCurrent = () => readEditorConfig(this.fetch, active, kind, id);
    if (dryRun === true) {
      const current = await readCurrent();
      await withHa(
        this,
        async ({ session, token }) => {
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
                issues: issueList(issues)
              }),
              token
            )
          );
        },
        active
      );
      return;
    }
    const previewHint = `Review the live config with \`hactl rollback ${backupId} --dry-run\` before retrying.`;
    const editorText = {
      name: `${kind} "${id}"`,
      absent: 'does not exist',
      present: 'exists',
      hint: previewHint
    };
    const requireAbsent = async () =>
      checkLiveGuard(
        (await readCurrent()) === null ? null : 'present',
        { ifAbsent: true },
        editorText
      );
    if (ifHash === undefined) {
      await requireAbsent();
      await withHa(
        this,
        async ({ session, token }) => {
          await rejectYamlCollision(session, token, kind, id);
        },
        active
      );
      await requireAbsent();
    } else {
      const current = await readCurrent();
      checkLiveGuard(current === null ? null : configHash(current), flags, editorText);
    }
    const saved = await persistEditorConfig(
      this.fetch,
      active,
      kind,
      id,
      { body: config },
      readCurrent
    );
    if (saved === null || !sameConfig(kind, saved, config)) {
      throw new HaError(
        `the restored ${kind} "${id}" does not match the backup`,
        `The backup file is still in the state folder. ${previewHint}`
      );
    }
    printJson(
      this,
      compact({
        operation: 'rollback',
        kind,
        id,
        hash: configHash(saved),
        verified: true
      })
    );
  }
});
