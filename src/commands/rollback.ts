import { isDeepStrictEqual } from 'node:util';
import { buildCommand } from '@stricli/core';
import { resolveActiveContext, type ActiveContext } from '../active.ts';
import {
  componentScope,
  manifestHash,
  pushComponent,
  remoteManifest,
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
  type ComponentBackup,
  type EditorBackup
} from '../config-store.ts';
import { printJson, type HactlContext } from '../context.ts';
import { baseUrl } from '../contexts.ts';
import {
  assertNotRecoveryMode,
  dashboardReferencesOf,
  findDashboard,
  readDashboardBody,
  saveDashboardBody,
  type DashboardBody
} from '../dashboards.ts';
import { ConfigError, ConflictError, HaError, NotFoundError, UsageError } from '../errors.ts';
import { withHa } from '../ha.ts';
import { redactData } from '../redact.ts';
import { compact } from '../resources.ts';
import { sha256 } from '../util.ts';
import { liveReferences, rejectYamlCollision, unknownRefs } from './config-refs.ts';

interface RollbackFlags {
  readonly dryRun?: boolean;
  readonly ifHash?: string;
  readonly ifAbsent?: boolean;
}

const isDashboardBody = (value: unknown): value is DashboardBody =>
  typeof value === 'string' ||
  (typeof value === 'object' && value !== null && !Array.isArray(value));

async function rollbackComponent(
  context: HactlContext,
  active: ActiveContext,
  backup: ComponentBackup,
  flags: RollbackFlags
): Promise<void> {
  if (flags.ifAbsent === true) {
    throw new UsageError(
      'component rollback requires --if-hash <sha256>; --if-absent is not supported for components'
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
  if (live.absent || live.hash !== flags.ifHash!.toLowerCase()) {
    throw new ConflictError(
      live.absent
        ? `component "${domain}" is not present, so --if-hash cannot match`
        : `component "${domain}" changed since the --if-hash hash was read`,
      previewHint
    );
  }
  if (restore.length === 0) {
    printJson(context, {
      kind: 'custom-component',
      id: domain,
      hash: live.hash,
      restored: [],
      restartRequired: false
    });
    return;
  }
  const backupBytes = new Map(files.map((file) => [file.path, file.bytes]));
  const result = await pushComponent({
    ssh: context.ssh,
    sshBytes: context.sshBytes,
    scope,
    domain,
    token,
    desired,
    bytes: async () =>
      new Map(restore.map((path) => [path, backupBytes.get(path)!] as [string, Buffer])),
    live,
    expected: flags.ifHash!.toLowerCase(),
    mtime: Math.floor(context.now().getTime() / 1000),
    unverifiedHint: 'Inspect the live component before retrying; it may be partially updated.'
  });
  if (result.type === 'refused') {
    const error = result.error as Error;
    throw result.mismatch === 'guard' && error instanceof ConflictError
      ? new ConflictError(error.message, previewHint)
      : error;
  }
  if (result.type === 'unverified') throw result.error;
  printJson(
    context,
    redactData(
      {
        kind: 'custom-component',
        id: domain,
        hash: result.hash,
        restored: [...result.added, ...result.changed],
        restartRequired: true
      },
      token
    )
  );
}

async function rollbackDashboard(
  context: HactlContext,
  active: ActiveContext,
  backup: EditorBackup,
  flags: RollbackFlags
): Promise<void> {
  if (flags.ifAbsent === true) {
    throw new UsageError(
      'dashboard rollback requires --if-hash <sha256>; --if-absent is not supported for dashboards'
    );
  }
  if (!isDashboardBody(backup.config)) {
    throw new ConfigError(`backup "${backup.backupId}" does not contain a valid dashboard body`);
  }
  const { id: urlPath, config } = backup;
  const previewHint = `Review the live dashboard with \`hactl rollback ${backup.backupId} --dry-run\` before retrying.`;
  await withHa(
    context,
    async ({ session, token }) => {
      const dashboard = await findDashboard(session, token, urlPath);
      await assertNotRecoveryMode(session, token);
      if (dashboard.mode !== 'storage') {
        throw new ConflictError(
          `dashboard "${urlPath}" is in YAML mode and cannot be restored with hactl rollback`
        );
      }
      const live = await readDashboardBody(session, token, dashboard, false);
      const nextHash = configHash(config);
      if (flags.dryRun === true) {
        const issues = unknownRefs(
          dashboardReferencesOf(config),
          await liveReferences(session, token)
        );
        printJson(
          context,
          redactData(
            compact({
              operation: 'rollback',
              kind: 'dashboard',
              id: urlPath,
              currentHash: live.absent ? undefined : live.hash,
              bodyAbsent: live.absent ? true : undefined,
              nextHash,
              diff: configDiff(live.absent ? {} : live.body, config, token),
              issues: issues.map((issue) =>
                compact({ path: issue.path, kind: issue.kind, reference: issue.id })
              )
            }),
            token
          )
        );
        return;
      }
      if (live.absent || live.hash !== flags.ifHash!.toLowerCase()) {
        throw new ConflictError(
          live.absent
            ? `dashboard "${urlPath}" has no saved body, so --if-hash cannot match`
            : `dashboard "${urlPath}" changed since the --if-hash hash was read`,
          previewHint
        );
      }
      await saveDashboardBody(session, active, urlPath, config);
      const saved = await readDashboardBody(session, token, dashboard, false);
      if (saved.absent || saved.hash !== nextHash) {
        throw new HaError(
          `the restored dashboard "${urlPath}" does not match the backup`,
          `The backup file is still in the state folder. ${previewHint}`
        );
      }
      printJson(
        context,
        compact({
          operation: 'rollback',
          kind: 'dashboard',
          id: urlPath,
          hash: saved.hash,
          verified: true
        })
      );
    },
    active
  );
}

export const rollbackCommand = buildCommand<RollbackFlags, [string], HactlContext>({
  docs: {
    brief: 'Restore an automation, script, scene, dashboard or component from a backup',
    fullDescription: `Restore an automation, script, scene, dashboard or component from a backup

Reads a backup that \`hactl apply\` or \`hactl components push\` wrote as private
recovery data in the hactl state folder: ~/.local/state/hactl/backups/<backupId>.json,
or under $XDG_STATE_HOME/hactl/backups. The backup's context name and normalized URL
must match the active context, or rollback fails with usage_error before contacting
Home Assistant. A component backup's SSH target and install must match too. A missing
backup ID fails with not_found; invalid backup JSON or fields fail with config_error.

Rollback needs an administrator token (for the editor config API or Lovelace
WebSocket save); an authorization refusal fails with ha_error.
- For automation, script and scene backups: a restore requires exactly one of
  --if-hash <sha256> (match the reviewed currentHash) or --if-absent (recreate a
  confirmed missing editor config). Neither flag can be used with --dry-run.
- For dashboard backups: a restore requires --if-hash <sha256> (--if-absent is not
  supported; rollback never clears a dashboard body or changes dashboard metadata).
  YAML-mode dashboards fail with conflict, and Home Assistant's recovery mode fails
  with ha_error.
- For custom-component backups: a restore requires --if-hash <sha256> of the live
  manifest (--if-absent is not supported), and the domain must be in the context's
  component allowlist. The backup's files are laid over the live tree without
  removing any, pushed over SSH with the hash rechecked remotely and verified by
  read-back. Success prints {kind, id, hash, restored, restartRequired: true}.
Rollback checks the expectation immediately before writing. A mismatch or a
conflicting YAML-defined ID fails with conflict without writing. An unavailable
read is an error, not absence. The check is client-side and cannot prevent a change
racing after the check.

Rollback does not block on unknown references. It changes the instance but leaves
the original backup in place and does not create a new one.
After writing, the config or dashboard body is read back and compared as with apply
(for dashboards, read-back verifies persistence, not that the frontend renders the
body). A mismatch fails with ha_error after the write. Success prints JSON
{operation: "rollback", kind, id, hash, verified: true} with the read-back hash.

--dry-run writes nothing. For a component backup it prints redacted JSON
{kind, id, currentHash | currentAbsent: true, restore, unchanged}: the live manifest
hash, the backup paths differing from live, and the count matching. For other backups
it prints
{operation, kind, id, currentHash, currentAbsent, bodyAbsent, nextHash, diff, issues}.
"currentHash" is the exact canonical hash of the stored config or dashboard body.
For a missing editor config, "currentAbsent": true appears instead; for a confirmed
missing dashboard body, "bodyAbsent": true appears instead. An unavailable read
fails rather than previewing absence.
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
        brief:
          'Restore only if the live config, dashboard body or component manifest has this hash',
        placeholder: 'sha256'
      },
      ifAbsent: {
        kind: 'boolean',
        optional: true,
        brief:
          'Restore only if the editor config is confirmed absent (only for automations, scripts and scenes)'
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
    if (ifHash !== undefined && !/^[a-f0-9]{64}$/i.test(ifHash)) {
      throw new UsageError('--if-hash must be a 64-digit hexadecimal SHA-256 hash');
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
    if (backup.kind === 'dashboard') {
      await rollbackDashboard(this, active, backup, flags);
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
                issues: issues.map((issue) =>
                  compact({ path: issue.path, kind: issue.kind, reference: issue.id })
                )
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
    const requireAbsent = async () => {
      if ((await readCurrent()) !== null) {
        throw new ConflictError(`${kind} "${id}" exists, so --if-absent cannot match`, previewHint);
      }
    };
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
      if (current === null || configHash(current) !== ifHash.toLowerCase()) {
        throw new ConflictError(
          current === null
            ? `${kind} "${id}" does not exist, so --if-hash cannot match`
            : `${kind} "${id}" changed since the --if-hash hash was read`,
          previewHint
        );
      }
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
      compact({ operation: 'rollback', kind, id, hash: configHash(saved), verified: true })
    );
  }
});
