import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { buildCommand, buildRouteMap } from '@stricli/core';
import { resolveActiveContext } from '../active.ts';
import {
  componentScope,
  exportScript,
  guardMismatch,
  localManifest,
  manifestHash,
  maxComponentBytes,
  maxComponentDepth,
  maxComponentFiles,
  remoteCommand,
  remoteManifest,
  writeScript,
  type ComponentFile,
  type ComponentManifest,
  type ComponentScope
} from '../components.ts';
import { newBackupId } from '../config-store.ts';
import { printJson, type HactlContext } from '../context.ts';
import { ConflictError, HaError, NotFoundError, UsageError } from '../errors.ts';
import { isNotFound } from '../json-file.ts';
import { stateFolder } from '../paths.ts';
import { hasRedactionPlaceholder, redactText } from '../redact.ts';
import type { Secret } from '../secret.ts';
import { runRemoteBytes } from '../ssh.ts';
import { locked, privateDir, replaceBytes, save } from '../sync-state.ts';
import { parseTar, tarBytes, TarError, type TarEntry } from '../tar.ts';

const sha256Pattern = /^[0-9a-f]{64}$/i;

interface PullFlags {
  readonly out?: string;
  readonly dryRun?: boolean;
}

const describe = (scope: ComponentScope, domain: string): string =>
  `custom_components/${domain} on ${scope.target}`;

const entriesManifest = (entries: readonly TarEntry[]): ComponentFile[] =>
  entries.map((entry) => ({
    path: entry.path,
    size: entry.bytes.length,
    sha256: createHash('sha256').update(entry.bytes).digest('hex')
  }));

const sameFiles = (a: readonly ComponentFile[], b: readonly ComponentFile[]): boolean => {
  if (a.length !== b.length) return false;
  const hashes = new Map(a.map((file) => [file.path, file.sha256]));
  return b.every((file) => hashes.get(file.path) === file.sha256);
};

/** Streams the tree as tar and parses it; exit codes map to the same refusals as remoteManifest. */
async function fetchTree(
  context: HactlContext,
  scope: ComponentScope,
  domain: string,
  token: Secret
): Promise<TarEntry[]> {
  const result = await runRemoteBytes(
    context.sshBytes,
    scope.target,
    remoteCommand(scope, exportScript(domain)),
    undefined,
    token
  );
  if (result.code !== 0) {
    if (result.code === 4) {
      throw new NotFoundError(`${describe(scope, domain)} is not present`);
    }
    const detail = redactText(result.stderr.trim(), token);
    throw new HaError(
      `could not export ${describe(scope, domain)}${detail === '' ? '' : `: ${detail}`}`
    );
  }
  try {
    return parseTar(result.stdout);
  } catch (exc) {
    if (exc instanceof TarError) {
      throw new HaError(`the export of ${describe(scope, domain)} was invalid: ${exc.message}`);
    }
    throw exc;
  }
}

function requireShareable(what: string, text: string, token: Secret): void {
  if (redactText(text, token) !== text || hasRedactionPlaceholder(text)) {
    throw new ConflictError(
      'shared redaction would prevent a deployable export; no files were written',
      `Remove credentials or redaction placeholders from the ${what} before exporting.`
    );
  }
}

/** A path need only survive the token's own redaction; placeholder words in names are inert. */
function requireShareablePath(path: string, token: Secret): void {
  if (redactText(path, token) !== path) {
    throw new ConflictError(
      'shared redaction would prevent a deployable export; no files were written',
      'Rename the component file or folder that contains credential-like text.'
    );
  }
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
      throw new NotFoundError(`${describe(scope, domain)} is not present`);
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
    const entries = await fetchTree(this, scope, domain, token);
    if (!sameFiles(entriesManifest(entries), manifest.files)) {
      throw new HaError(`${describe(scope, domain)} changed during export; nothing was written`);
    }
    for (const entry of entries) {
      requireShareable('component files', entry.bytes.toString('utf8'), token);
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

interface PushDiff {
  readonly added: string[];
  readonly changed: string[];
  readonly unchanged: number;
  readonly omitted: string[];
}

function diffManifests(desired: ComponentManifest, live: ComponentManifest): PushDiff {
  const wanted = desired.absent ? [] : desired.files;
  const liveByPath = new Map((live.absent ? [] : live.files).map((file) => [file.path, file]));
  return {
    added: wanted.filter((file) => !liveByPath.has(file.path)).map((file) => file.path),
    changed: wanted
      .filter((file) => {
        const current = liveByPath.get(file.path);
        return current !== undefined && current.sha256 !== file.sha256;
      })
      .map((file) => file.path),
    unchanged: wanted.filter((file) => liveByPath.get(file.path)?.sha256 === file.sha256).length,
    omitted: (live.absent ? [] : live.files)
      .filter((file) => !wanted.some((wantedFile) => wantedFile.path === file.path))
      .map((file) => file.path)
  };
}

function checkPushGuard(
  flags: PushFlags,
  scope: ComponentScope,
  domain: string,
  live: ComponentManifest
): void {
  const name = describe(scope, domain);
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

const movedLines = (stdout: Buffer): Set<string> =>
  new Set(
    stdout
      .toString('utf8')
      .split('\n')
      .filter((line) => line.startsWith('moved '))
      .map((line) => line.slice('moved '.length))
  );

interface PushOutcome {
  readonly verified: string[];
  readonly unknown: string[];
  readonly untouched: string[];
}

/** Reports how far an ambiguous write got, per file: read-back result wins, else the moved lines. */
function classifyPush(
  written: readonly string[],
  desired: ComponentManifest,
  live: ComponentManifest,
  moved: ReadonlySet<string>,
  back: ComponentManifest | undefined
): PushOutcome {
  const outcome: PushOutcome = { verified: [], unknown: [], untouched: [] };
  if (back === undefined) {
    return { verified: [], unknown: [...written], untouched: [] };
  }
  const desiredByPath = new Map(
    (desired.absent ? [] : desired.files).map((file) => [file.path, file])
  );
  const liveByPath = new Map((live.absent ? [] : live.files).map((file) => [file.path, file]));
  const backByPath = new Map((back.absent ? [] : back.files).map((file) => [file.path, file]));
  for (const path of written) {
    const now = backByPath.get(path);
    if (now !== undefined && now.sha256 === desiredByPath.get(path)?.sha256) {
      outcome.verified.push(path);
    } else if (!moved.has(path)) {
      const before = liveByPath.get(path);
      if (before === undefined ? now === undefined : now?.sha256 === before.sha256) {
        outcome.untouched.push(path);
      } else {
        outcome.unknown.push(path);
      }
    } else {
      outcome.unknown.push(path);
    }
  }
  return outcome;
}

async function failPush(
  context: HactlContext,
  scope: ComponentScope,
  domain: string,
  preimage: string,
  moved: ReadonlySet<string>,
  desired: ComponentManifest,
  live: ComponentManifest,
  written: readonly string[]
): Promise<never> {
  const back = await remoteManifest(context.ssh, scope, domain).catch(() => undefined);
  const outcome = classifyPush(written, desired, live, moved, back);
  const list = (name: string, paths: readonly string[]) =>
    `${name}: ${paths.length === 0 ? 'none' : paths.join(', ')}`;
  throw new HaError(
    `push of "${domain}" did not verify (${list('verified', outcome.verified)}; ${list(
      'unknown',
      outcome.unknown
    )}; ${list('untouched', outcome.untouched)}); preimage "${preimage}"`,
    'Inspect the live component before retrying; it may be partially updated.'
  );
}

async function pushLocked(
  context: HactlContext,
  flags: PushFlags,
  scope: ComponentScope,
  domain: string,
  source: string,
  desired: ComponentManifest & { readonly absent: false },
  live: ComponentManifest,
  diff: PushDiff,
  token: Secret,
  contextName: string
): Promise<void> {
  const state = join(stateFolder(context.env, context.homedir), 'components');
  const lock = createHash('sha256')
    .update(JSON.stringify([scope.target, scope.install, domain]))
    .digest('hex');
  await locked(state, lock, async () => {
    const replaced = new Map<string, Buffer>();
    if (diff.changed.length > 0) {
      const entries = await fetchTree(context, scope, domain, token);
      if (manifestHash(entriesManifest(entries)) !== (live.absent ? '' : live.hash)) {
        throw new ConflictError(`${describe(scope, domain)} changed while its files were read`);
      }
      for (const entry of entries) {
        if (diff.changed.includes(entry.path)) {
          replaced.set(entry.path, entry.bytes);
        }
      }
      const secret = Buffer.from(token.reveal(), 'utf8');
      if ([...replaced.values()].some((bytes) => bytes.includes(secret))) {
        throw new HaError(
          `${describe(scope, domain)} contains the active token, so no preimage was written and the live files were not changed`
        );
      }
    }
    const preimage = newBackupId(context.now());
    const root = join(state, 'preimages', preimage);
    await save(join(root, 'manifest.json'), {
      version: 1,
      context: contextName,
      target: scope.target,
      install: scope.install,
      domain,
      manifest: live,
      createdAt: context.now().toISOString(),
      replaced: diff.changed
    });
    await Promise.all(
      [...replaced].map(async ([path, bytes]) => {
        const file = join(root, 'files', ...path.split('/'));
        await privateDir(dirname(file));
        await replaceBytes(file, bytes, true);
      })
    );
    const written = [...diff.added, ...diff.changed];
    const desiredByPath = new Map(desired.files.map((file) => [file.path, file]));
    const manifest = Buffer.from(
      written.map((path) => `${desiredByPath.get(path)?.sha256 as string}  ${path}`).join('\n') +
        '\n',
      'utf8'
    );
    // A real mtime invalidates stale __pycache__ bytecode, which Python validates by source mtime.
    const archive = tarBytes(
      [
        { path: 'manifest', bytes: manifest },
        ...(await Promise.all(
          written.map(async (path) => ({
            path: `files/${path}`,
            bytes: await readFile(join(source, ...path.split('/')))
          }))
        ))
      ],
      Math.floor(context.now().getTime() / 1000)
    );
    const expected = flags.ifAbsent === true ? 'absent' : (flags.ifHash as string).toLowerCase();
    const result = await context.sshBytes(
      scope.target,
      remoteCommand(scope, writeScript(domain, expected)),
      archive
    );
    if (result.code === guardMismatch) {
      throw new ConflictError(
        `${describe(scope, domain)} changed between the check and the write`,
        `Read it again with \`hactl components pull ${domain} --dry-run\`.`
      );
    }
    if (result.code !== 0) {
      return failPush(
        context,
        scope,
        domain,
        preimage,
        movedLines(result.stdout),
        desired,
        live,
        written
      );
    }
    const back = await remoteManifest(context.ssh, scope, domain, token).catch(() => undefined);
    if (back === undefined || back.absent || back.hash !== desired.hash) {
      return failPush(
        context,
        scope,
        domain,
        preimage,
        movedLines(result.stdout),
        desired,
        live,
        written
      );
    }
    printJson(context, {
      domain,
      hash: desired.hash,
      added: diff.added.map((path) => redactText(path, token)),
      changed: diff.changed.map((path) => redactText(path, token)),
      restartRequired: true,
      preimage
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

Before writing, the live bytes of every replaced file are saved as a preimage in
$XDG_STATE_HOME/hactl/components/preimages/<id> (or
~/.local/state/hactl/components/preimages/<id>), with mode 0700 folders and 0600
files. A failed or unverifiable write reports which files verified, which are
unknown and which were left untouched, and names the preimage.

A pushed component does not load or reload by itself: restarting Home
Assistant is a separate manual action.

--dry-run prints {domain, live, hash, added, changed, unchanged} and only reads.
Success prints {domain, hash, added, changed, restartRequired, preimage}.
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
        `${describe(scope, domain)} has files missing from --from: ${diff.omitted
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
    await pushLocked(
      this,
      flags,
      scope,
      domain,
      source,
      desired,
      live,
      diff,
      token,
      active.context.name
    );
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
