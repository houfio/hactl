import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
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
  requireVerified,
  requireShareablePath,
  requireShareableText,
  sameComponentFiles,
  writeComponentTree,
  type ComponentDiff,
  type ComponentManifest,
  type ComponentScope,
  type PresentManifest
} from '../components.ts';
import { backUp } from '../config-store.ts';
import { printJson, type HactlContext } from '../context.ts';
import { ConflictError, HaError, NotFoundError, UsageError } from '../errors.ts';
import { pathExists } from '../json-file.ts';
import { stateFolder } from '../paths.ts';
import { redactText } from '../redact.ts';
import { locked } from '../state-files.ts';
import { sha256 } from '../util.ts';
import { checkLiveGuard, parseHash } from './guard.ts';

interface PullFlags {
  readonly out?: string;
  readonly dryRun?: boolean;
}

const pullCommand = buildCommand<PullFlags, [string], HactlContext>({
  docs: {
    brief: 'Export an allowed custom component over SSH',
    fullDescription: `Export an allowed custom component over SSH

Prints the component's manifest with --dry-run, or copies
/config/custom_components/<domain> into a new local directory. The domain must
be in the context's component allowlist (see \`hactl ctx set <name> --component
<domain>\`). Cached interpreter files (__pycache__ folders and *.pyc files) are
never exported. Trees are limited to ${maxComponentFiles} files,
${maxComponentBytes / 1024 / 1024} MiB total and paths ${maxComponentDepth}
levels deep. After the transfer, the received files
are compared to the manifest and verified again on disk. An export containing
the context token or a redaction placeholder is refused with nothing written,
naming the offending file and the first redacted line or path.

--out <directory> is required unless --dry-run. The path must not exist: files
are written to a hidden sibling directory first and renamed into place, so a
failed export leaves nothing behind.

Success prints {domain, out, hash, files}. --dry-run prints
{domain, hash, files: [{path, size, sha256}]} and transfers no bytes.

Recognizable secrets print as REDACTED. Others may not.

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
      if (await pathExists(out)) {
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
      requireShareablePath(`custom_components/${redactText(domain, token)}`, file.path, token);
    }
    const outDir = out as string;
    const entries = await fetchComponentTree(this.ssh, scope, domain, token);
    if (!sameComponentFiles(componentBytesManifest(entries), manifest.files)) {
      throw new HaError(
        `${describeComponent(scope, domain)} changed during export. Nothing was written`
      );
    }
    for (const entry of entries) {
      requireShareableText(
        `custom_components/${redactText(domain, token)}/${redactText(entry.path, token)}`,
        entry.bytes.toString('utf8'),
        token
      );
    }
    await writeComponentTree(
      outDir,
      new Map(entries.map((entry) => [entry.path, entry.bytes])),
      manifest.hash,
      new ConflictError(`--out ${flags.out as string} appeared during export`)
    );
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
  readonly removeMissing?: boolean;
}

function checkPushGuard(
  flags: PushFlags,
  scope: ComponentScope,
  domain: string,
  live: ComponentManifest
): void {
  checkLiveGuard(live.absent ? null : live.hash, flags, {
    name: describeComponent(scope, domain),
    absent: 'is not present',
    present: 'is already present',
    hint: `Read it again with \`hactl components pull ${domain} --dry-run\`.`,
    absentHint: 'Pass --if-absent for the first push.',
    presentHint: `Read it with \`hactl components pull ${domain} --dry-run\` and pass --if-hash.`
  });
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
  const lock = sha256(JSON.stringify([scope.target, scope.install, domain]));
  await locked(state, lock, async () => {
    const written = [...diff.added, ...diff.changed];
    const result = await pushComponent({
      ssh: context.ssh,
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
      removeOmitted: flags.removeMissing === true,
      expected: flags.ifAbsent === true ? 'absent' : (flags.ifHash as string),
      now: context.now(),
      saveBackup: async (backedUp) => {
        if (backedUp.size === 0) return undefined;
        return backUp(context, active, {
          kind: 'custom-component',
          id: domain,
          ssh: scope.target,
          install: scope.install,
          manifest: live,
          files: [...backedUp.entries()].map(([path, body]) => ({
            path,
            base64: body.toString('base64')
          }))
        });
      },
      unverifiedHint: 'Inspect the live component before retrying. It may be partially updated.'
    });
    const verified = requireVerified(
      result,
      `Read it again with \`hactl components pull ${domain} --dry-run\`.`
    );
    printJson(context, {
      domain,
      hash: desired.hash,
      added: diff.added.map((path) => redactText(path, token)),
      changed: diff.changed.map((path) => redactText(path, token)),
      removed: verified.removed.map((path) => redactText(path, token)),
      restartRequired: true,
      ...(verified.backup === undefined ? {} : { backupId: verified.backup })
    });
  });
}

const pushCommand = buildCommand<PushFlags, [string], HactlContext>({
  docs: {
    brief: 'Replace an allowed custom component over SSH',
    fullDescription: `Replace an allowed custom component over SSH

Copies a local directory to /config/custom_components/<domain> on the active
context. The domain must be in the context's component allowlist (see
\`hactl ctx set <name> --component <domain>\`). The source must be a plain
directory of regular files: symlinks, hard links, special files, names with
control characters, __pycache__ folders and *.pyc files are refused or skipped.
Trees are limited
to ${maxComponentFiles} files, ${maxComponentBytes / 1024 / 1024} MiB total and
paths ${maxComponentDepth} levels deep.

Unless --dry-run, exactly one of --if-hash or --if-absent is required: the push
fails conflict unless the live component still has the hash from a previous
pull or dry run, or is absent. The guard is rechecked remotely right before the
write, and a local lock stops two hactl pushes at once, but an external editor
can still race between check and write. Files are staged and moved one by one.
A file present on the instance but missing from --from fails conflict unless
--remove-missing is given: then it is removed on the instance after the new
files are in place, folders left empty are removed too, and the result lists
it under removed. --remove-missing requires --if-hash and a non-empty source,
and the removed files are backed up like replaced ones. When the source has
nothing to change or remove, the push is a noop and no remote command runs.

Before writing, the live bytes of every replaced or removed file are saved as a
backup in $XDG_STATE_HOME/hactl/backups/<backupId>.json (default
~/.local/state/hactl/backups), the same private recovery data \`hactl apply\`
writes, restored with \`hactl rollback\`. A push that only adds files writes no
backup. A failed or unverifiable write reports which files verified, which are
unknown and which were left untouched, and names the backup.

A pushed component does not load or reload by itself: restarting Home Assistant
is a separate manual action.

--dry-run prints {domain, live, hash, added, changed, removed, unchanged} and
only reads. Success prints {domain, hash, added, changed, removed,
restartRequired, backupId}.

Recognizable secrets print as REDACTED. Others may not.

  hactl components push my_integration --from integrations/my_integration --if-absent
  hactl components push my_integration --from integrations/my_integration --if-hash 9f86d081884c7d659a2feaa0c55ad015
  hactl components push my_integration --from integrations/my_integration --remove-missing --if-hash 9f86d081884c7d659a2feaa0c55ad015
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
        parse: parseHash,
        optional: true,
        brief: 'Fail conflict unless the live component still has this manifest hash',
        placeholder: 'sha256'
      },
      ifAbsent: {
        kind: 'boolean',
        optional: true,
        brief: 'Fail conflict unless the component is not present on the instance'
      },
      removeMissing: {
        kind: 'boolean',
        optional: true,
        brief: 'Remove live files missing from --from (requires --if-hash)'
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
    if (flags.removeMissing === true && flags.ifAbsent === true) {
      throw new UsageError(
        '--remove-missing cannot be combined with --if-absent: an absent component has nothing to remove'
      );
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
    if (flags.removeMissing === true && desired.files.length === 0) {
      throw new UsageError('--remove-missing requires a source with files');
    }
    const live = await remoteManifest(this.ssh, scope, domain, token);
    const diff = diffManifests(desired, live);
    if (diff.omitted.length > 0 && flags.removeMissing !== true) {
      throw new ConflictError(
        `${describeComponent(scope, domain)} has files missing from --from: ${diff.omitted
          .map((path) => redactText(path, token))
          .join(', ')}`,
        'Add them to the source or remove them on the instance with --remove-missing.'
      );
    }
    checkPushGuard(flags, scope, domain, live);
    const removed = flags.removeMissing === true ? diff.omitted : [];
    if (flags.dryRun === true) {
      printJson(this, {
        domain,
        live: live.absent ? { absent: true } : { absent: false, hash: live.hash },
        hash: desired.hash,
        added: diff.added.map((path) => redactText(path, token)),
        changed: diff.changed.map((path) => redactText(path, token)),
        removed: removed.map((path) => redactText(path, token)),
        unchanged: diff.unchanged
      });
      return;
    }
    if (diff.added.length === 0 && diff.changed.length === 0 && removed.length === 0) {
      printJson(this, {
        domain,
        hash: live.absent ? desired.hash : live.hash,
        added: [],
        changed: [],
        removed: [],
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

Reads and writes /config/custom_components/<domain> through the active
context's SSH target, on haos directly or inside the docker container. Only
domains in the context's component allowlist are touched. Allow one with
\`hactl ctx set <name> --component <domain>\`. Cached interpreter files are
never transferred, and files are removed from the instance only with
--remove-missing. A push does not load the component: restarting Home
Assistant is a separate manual action.
Both commands fail before any remote call when SSH is not configured.

  hactl components pull my_integration --out integrations/my_integration
  hactl components push my_integration --from integrations/my_integration --if-absent`
  }
});
