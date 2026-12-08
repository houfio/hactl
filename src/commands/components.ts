import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { buildCommand, buildRouteMap } from '@stricli/core';
import { resolveActiveContext, type ActiveContext } from '../active.ts';
import {
  componentBytesManifest,
  componentScope,
  describeComponent,
  diffManifests,
  fetchComponentTree,
  localManifest,
  maxComponentBytes,
  maxComponentDepth,
  maxComponentFiles,
  pushComponent,
  remoteManifest,
  requireShareablePath,
  requireShareableText,
  sameComponentFiles,
  type ComponentDiff,
  type ComponentManifest,
  type ComponentScope,
  type PresentManifest
} from '../components.ts';
import { backupsFolder, newBackupId, writeBackup } from '../config-store.ts';
import { printJson, type HactlContext } from '../context.ts';
import { baseUrl } from '../contexts.ts';
import { ConflictError, HaError, NotFoundError, UsageError } from '../errors.ts';
import { isNotFound } from '../json-file.ts';
import { stateFolder } from '../paths.ts';
import { redactText } from '../redact.ts';
import { locked } from '../state-files.ts';

const sha256Pattern = /^[0-9a-f]{64}$/i;

interface PullFlags {
  readonly out?: string;
  readonly dryRun?: boolean;
}

const exists = async (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    (exc: unknown) => {
      if (isNotFound(exc)) return false;
      throw exc;
    }
  );

const pullCommand = buildCommand<PullFlags, [string], HactlContext>({
  docs: {
    brief: 'Export an allowed custom component over SSH',
    fullDescription: `Export an allowed custom component over SSH

Prints the component's manifest with --dry-run, or copies
/config/custom_components/<domain> from the active context into a new local
directory. The domain must be in the context's component allowlist first (see
\`hactl ctx set <name> --component <domain>\`). Cached interpreter files
(__pycache__ folders and *.pyc files) are never part of an export. Trees are
limited to ${maxComponentFiles} files, ${maxComponentBytes / 1024 / 1024} MiB total and paths ${maxComponentDepth} levels deep.
After the transfer, the received files are compared to the manifest and then
verified again on disk; an export that contains the context token or a
redaction placeholder is refused, and nothing is written.

--out <directory> is required unless --dry-run. The path must not exist: files
are written to a hidden sibling directory first and renamed into place, so a
failed export leaves nothing behind.

Success prints {domain, out, hash, files}. --dry-run prints
{domain, hash, files: [{path, size, sha256}]} and transfers no file bytes.
Recognizable credentials print as REDACTED, but a secret without a
recognizable name or shape cannot be caught — review the output before
sharing it.

Replace the example domain with one from your instance:

  hactl components pull my_integration --out integrations/my_integration
  hactl components pull my_integration --dry-run`
  },
  parameters: {
    flags: {
      out: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Create this directory with the exported files (must not exist)',
        placeholder: 'directory'
      },
      dryRun: {
        kind: 'boolean',
        optional: true,
        brief: 'Print the remote manifest without transferring or writing files'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [{ brief: 'Custom component domain', placeholder: 'domain', parse: String }]
    }
  },
  async func(this: HactlContext, flags, domain) {
    const active = await resolveActiveContext(this);
    const scope = componentScope(active.context, domain);
    const { token } = active;
    let out: string | undefined;
    if (flags.dryRun !== true) {
      if (flags.out === undefined) {
        throw new UsageError(
          'hactl components pull requires --out <directory> (or --dry-run to only inspect)'
        );
      }
      out = resolve(this.cwd, flags.out);
      if (await exists(out)) {
        throw new UsageError(`--out ${flags.out} already exists`);
      }
    }
    const manifest = await remoteManifest(this.ssh, scope, domain, token);
    if (manifest.absent) {
      throw new NotFoundError(`${describeComponent(scope, domain)} is not present`);
    }
    if (flags.dryRun === true) {
      printJson(this, {
        domain,
        hash: manifest.hash,
        files: manifest.files.map((file) => ({
          path: redactText(file.path, token),
          size: file.size,
          sha256: file.sha256
        }))
      });
      return;
    }
    for (const file of manifest.files) {
      requireShareablePath(file.path, token);
    }
    const outDir = out as string;
    const entries = await fetchComponentTree(this.sshBytes, scope, domain, token);
    if (!sameComponentFiles(componentBytesManifest(entries), manifest.files)) {
      throw new HaError(
        `${describeComponent(scope, domain)} changed during export; nothing was written`
      );
    }
    for (const entry of entries) {
      requireShareableText('component files', entry.bytes.toString('utf8'), token);
    }
    const temp = await mkdtemp(join(dirname(outDir), '.hactl-pull-'));
    try {
      await Promise.all(
        entries.map(async (entry) => {
          const target = join(temp, ...entry.path.split('/'));
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, entry.bytes);
        })
      );
      const written = await localManifest(temp);
      if (written.absent || written.hash !== manifest.hash) {
        throw new HaError('the exported files did not match the remote manifest');
      }
      if (await exists(outDir)) {
        throw new ConflictError(`--out ${flags.out as string} appeared during export`);
      }
      await rename(temp, outDir);
    } catch (exc) {
      await rm(temp, { recursive: true, force: true });
      throw exc;
    }
    printJson(this, {
      domain,
      out: flags.out,
      hash: manifest.hash,
      files: manifest.files.length
    });
  }
});

interface PushFlags {
  readonly from?: string;
  readonly dryRun?: boolean;
  readonly ifHash?: string;
  readonly ifAbsent?: boolean;
}

function checkPushGuard(
  flags: PushFlags,
  scope: ComponentScope,
  domain: string,
  live: ComponentManifest
): void {
  const name = describeComponent(scope, domain);
  if (flags.ifHash !== undefined) {
    if (live.absent) {
      throw new ConflictError(
        `${name} is not present, so --if-hash cannot match`,
        'Pass --if-absent for the first push.'
      );
    }
    if (live.hash !== flags.ifHash.toLowerCase()) {
      throw new ConflictError(
        `${name} changed since the --if-hash hash was read`,
        `Read it again with \`hactl components pull ${domain} --dry-run\`.`
      );
    }
  }
  if (flags.ifAbsent === true && !live.absent) {
    throw new ConflictError(
      `${name} is already present, so --if-absent cannot match`,
      `Read it with \`hactl components pull ${domain} --dry-run\` and pass --if-hash.`
    );
  }
}

async function pushLocked(
  context: HactlContext,
  flags: PushFlags,
  scope: ComponentScope,
  domain: string,
  source: string,
  desired: PresentManifest,
  live: ComponentManifest,
  diff: ComponentDiff,
  active: ActiveContext
): Promise<void> {
  const { token } = active;
  const state = join(stateFolder(context.env, context.homedir), 'components');
  const lock = createHash('sha256')
    .update(JSON.stringify([scope.target, scope.install, domain]))
    .digest('hex');
  await locked(state, lock, async () => {
    const written = [...diff.added, ...diff.changed];
    const result = await pushComponent({
      ssh: context.ssh,
      sshBytes: context.sshBytes,
      scope,
      domain,
      token,
      desired,
      bytes: async () =>
        new Map(
          await Promise.all(
            written.map(
              async (path) =>
                [path, await readFile(join(source, ...path.split('/')))] as [string, Buffer]
            )
          )
        ),
      live,
      expected: flags.ifAbsent === true ? 'absent' : (flags.ifHash as string).toLowerCase(),
      mtime: Math.floor(context.now().getTime() / 1000),
      saveBackup: async (replaced) => {
        if (replaced.size === 0) return undefined;
        const backupId = newBackupId(context.now());
        await writeBackup(backupsFolder(context), {
          backupId,
          context: active.context.name,
          url: baseUrl(active.context),
          kind: 'custom-component',
          id: domain,
          createdAt: context.now().toISOString(),
          ssh: scope.target,
          install: scope.install,
          manifest: live,
          files: [...replaced.entries()].map(([path, body]) => ({
            path,
            base64: body.toString('base64')
          }))
        });
        return backupId;
      },
      unverifiedHint: 'Inspect the live component before retrying; it may be partially updated.'
    });
    if (result.type === 'refused') {
      const error = result.error as Error;
      throw result.mismatch === 'guard' && error instanceof ConflictError
        ? new ConflictError(
            error.message,
            `Read it again with \`hactl components pull ${domain} --dry-run\`.`
          )
        : error;
    }
    if (result.type === 'unverified') throw result.error;
    printJson(context, {
      domain,
      hash: desired.hash,
      added: diff.added.map((path) => redactText(path, token)),
      changed: diff.changed.map((path) => redactText(path, token)),
      restartRequired: true,
      ...(result.backup === undefined ? {} : { backupId: result.backup })
    });
  });
}

const pushCommand = buildCommand<PushFlags, [string], HactlContext>({
  docs: {
    brief: 'Replace an allowed custom component over SSH',
    fullDescription: `Replace an allowed custom component over SSH

Copies a local directory to /config/custom_components/<domain> on the active
context. The domain must be in the context's component allowlist first (see
\`hactl ctx set <name> --component <domain>\`). The source must be a plain
directory of regular files: symlinks, hard links, special files, names with
control characters, __pycache__ folders and *.pyc files are refused or skipped,
and trees are limited to ${maxComponentFiles} files, ${maxComponentBytes / 1024 / 1024} MiB total and paths
${maxComponentDepth} levels deep.

Unless --dry-run, exactly one of --if-hash or --if-absent is required: the push
fails conflict unless the live component still has the hash from a previous pull
or dry run, or is absent. The guard is checked again remotely right before the
write, and a local lock stops two hactl pushes at once — but an external editor
can still race between check and write. Files are staged and moved one by one;
a file present on the instance but missing from --from fails conflict, because
hactl never removes live files. When the source has nothing new to write, the
push is a noop and no remote command runs.

Before writing, the live bytes of every replaced file are saved as a backup in
$XDG_STATE_HOME/hactl/backups/<backupId>.json (or
~/.local/state/hactl/backups/<backupId>.json) — the same private recovery data
\`hactl apply\` writes, restored with \`hactl rollback\`. A push that only adds
files writes no backup. A failed or unverifiable write reports which files
verified, which are unknown and which were left untouched, and names the backup.

A pushed component does not load or reload by itself: restarting Home
Assistant is a separate manual action.

--dry-run prints {domain, live, hash, added, changed, unchanged} and only reads.
Success prints {domain, hash, added, changed, restartRequired, backupId}.
Recognizable credentials print as REDACTED, but a secret without a
recognizable name or shape cannot be caught — review the output before
sharing it.

Replace the example domain with one from your instance:

  hactl components push my_integration --from integrations/my_integration --if-absent
  hactl components push my_integration --from integrations/my_integration --if-hash <sha256>
  hactl components push my_integration --from integrations/my_integration --dry-run`
  },
  parameters: {
    flags: {
      from: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Local directory holding the desired component files',
        placeholder: 'directory'
      },
      dryRun: {
        kind: 'boolean',
        optional: true,
        brief: 'Print the live state and the planned diff without writing'
      },
      ifHash: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Fail conflict unless the live component still has this manifest hash',
        placeholder: 'sha256'
      },
      ifAbsent: {
        kind: 'boolean',
        optional: true,
        brief: 'Fail conflict unless the component is not present on the instance'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [{ brief: 'Custom component domain', placeholder: 'domain', parse: String }]
    }
  },
  async func(this: HactlContext, flags, domain) {
    const active = await resolveActiveContext(this);
    const scope = componentScope(active.context, domain);
    const { token } = active;
    if (flags.from === undefined) {
      throw new UsageError('hactl components push requires --from <directory>');
    }
    if (flags.ifHash !== undefined && flags.ifAbsent === true) {
      throw new UsageError('--if-hash and --if-absent cannot be combined');
    }
    if (flags.ifHash !== undefined && !sha256Pattern.test(flags.ifHash)) {
      throw new UsageError('--if-hash must be a 64-digit hexadecimal SHA-256 hash');
    }
    if (flags.dryRun !== true && flags.ifHash === undefined && flags.ifAbsent !== true) {
      throw new UsageError(
        'hactl components push requires --if-hash <sha256> or --if-absent (or use --dry-run to preview)'
      );
    }
    const source = resolve(this.cwd, flags.from);
    const desired = await localManifest(source);
    if (desired.absent) {
      throw new UsageError(`component source ${flags.from}: no such directory`);
    }
    const live = await remoteManifest(this.ssh, scope, domain, token);
    const diff = diffManifests(desired, live);
    if (diff.omitted.length > 0) {
      throw new ConflictError(
        `${describeComponent(scope, domain)} has files missing from --from: ${diff.omitted
          .map((path) => redactText(path, token))
          .join(', ')}`,
        'Add them to the source or delete them on the instance; hactl never removes live files.'
      );
    }
    checkPushGuard(flags, scope, domain, live);
    if (flags.dryRun === true) {
      printJson(this, {
        domain,
        live: live.absent ? { absent: true } : { absent: false, hash: live.hash },
        hash: desired.hash,
        added: diff.added.map((path) => redactText(path, token)),
        changed: diff.changed.map((path) => redactText(path, token)),
        unchanged: diff.unchanged
      });
      return;
    }
    if (diff.added.length === 0 && diff.changed.length === 0) {
      printJson(this, {
        domain,
        hash: live.absent ? desired.hash : live.hash,
        added: [],
        changed: [],
        restartRequired: false
      });
      return;
    }
    await pushLocked(this, flags, scope, domain, source, desired, live, diff, active);
  }
});

export const componentsRoutes = buildRouteMap<'pull' | 'push', HactlContext>({
  routes: {
    pull: pullCommand,
    push: pushCommand
  },
  docs: {
    brief: 'Export and replace allowlisted custom components over SSH',
    fullDescription: `Export and replace allowlisted custom components over SSH

Reads and writes /config/custom_components/<domain> through the active context's
SSH target, on haos directly or inside the docker container. Only domains in the
context's component allowlist are touched; allow one with
\`hactl ctx set <name> --component <domain>\`. Cached interpreter files are never
transferred, and hactl never removes files from the instance. A push does not
load the component: restarting Home Assistant is a separate manual action.
Both commands fail before any remote call when SSH is not configured.

  hactl components pull my_integration --out integrations/my_integration
  hactl components push my_integration --from integrations/my_integration --if-absent`
  }
});
