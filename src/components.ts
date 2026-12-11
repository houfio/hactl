import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { KindAdapter } from './apply.ts';
import type { ContextDefinition } from './contexts.ts';
import { ConflictError, HaError, NotFoundError, UsageError } from './errors.ts';
import { readHa } from './ha.ts';
import { pathExists } from './json-file.ts';
import { requireSshTarget, runRemote, shellQuote, type SshRunner } from './ssh.ts';
import { parseTar, tarBytes, TarError, validManifestPath, type TarEntry } from './tar.ts';
import { errorMessage, sha256 } from './util.ts';
import type { HaSession } from './ws.ts';

export const componentDomainPattern = /^[a-z0-9_]+$/;
export const maxComponentFiles = 2000;
export const maxComponentBytes = 64 * 1024 * 1024;
export const maxComponentDepth = 16;

export interface ComponentFile {
  /** Relative to the component root, `/`-separated. */
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}

export type ComponentManifest =
  | { readonly absent: true; readonly root?: string | undefined }
  | {
      readonly absent: false;
      readonly hash: string;
      readonly files: ComponentFile[];
      readonly root?: string | undefined;
    };

export type PresentManifest = ComponentManifest & { readonly absent: false };

/** The SSH scope a component tree is reached through. */
export interface ComponentScope {
  readonly target: string;
  readonly install: ContextDefinition['install'];
}

export function componentScope(context: ContextDefinition): ComponentScope {
  return { target: requireSshTarget(context), install: context.install };
}

/** A fixed hactl-built script runs under `sh -c` on haos, or inside the container on docker. */
export function remoteCommand(scope: ComponentScope, script: string): string {
  const wrapped = `sh -c ${shellQuote(script)}`;
  return scope.install.type === 'docker'
    ? `docker exec -i ${shellQuote(scope.install.container)} ${wrapped}`
    : wrapped;
}

const byUtf8 = (a: string, b: string): number =>
  Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

/** sha256 of the `${sha256}  ${path}` lines of the files sorted by UTF-8 path order. */
export function manifestHash(files: readonly ComponentFile[]): string {
  const sorted = [...files].sort((a, b) => byUtf8(a.path, b.path));
  const hash = createHash('sha256');
  for (const file of sorted) {
    hash.update(`${file.sha256}  ${file.path}\n`, 'utf8');
  }
  return hash.digest('hex');
}

function buildManifest(files: readonly ComponentFile[]): PresentManifest {
  const sorted = [...files].sort((a, b) => byUtf8(a.path, b.path));
  return { absent: false, hash: manifestHash(sorted), files: sorted };
}

/** Why a tree is unfit to transfer, or undefined when it is within bounds. */
function boundViolation(
  files: readonly { readonly path: string; readonly size: number }[]
): string | undefined {
  if (files.length > maxComponentFiles) {
    return `more than ${maxComponentFiles} files`;
  }
  let bytes = 0;
  for (const file of files) {
    bytes += file.size;
    if (file.path.split('/').length > maxComponentDepth) {
      return `a file deeper than ${maxComponentDepth} levels`;
    }
  }
  if (bytes > maxComponentBytes) {
    return `more than ${maxComponentBytes / 1024 / 1024} MiB`;
  }
  return undefined;
}

// eslint-disable-next-line no-control-regex -- Control characters in names are exactly what must be refused.
const controlChar = /[\x00-\x1f\x7f]/;

const parseRoot = (stdout: string): string | undefined => /^root (.+)$/m.exec(stdout)?.[1]?.trim();

function parseManifest(stdout: string, describe: string): PresentManifest {
  const files: ComponentFile[] = [];
  for (const line of stdout.split('\n')) {
    if (line === '' || line.startsWith('root ')) {
      continue;
    }
    const match = /^([0-9a-f]{64}) ([0-9]+) (.+)$/.exec(line);
    if (match === null || !validManifestPath(match[3] as string)) {
      throw new HaError(`${describe}: the remote manifest script returned unexpected output`);
    }
    files.push({ sha256: match[1] as string, size: Number(match[2]), path: match[3] as string });
  }
  const violation = boundViolation(files);
  if (violation !== undefined) {
    throw new HaError(`${describe} has ${violation}`);
  }
  const root = parseRoot(stdout);
  return { ...buildManifest(files), ...(root === undefined ? {} : { root }) };
}

// Exit codes of the remote script; any other nonzero means the read itself failed.
const refuseShape = 3;
const absent = 4;
const refuseSpecial = 6;
const refuseHardLink = 7;
const refuseName = 8;
const refuseCount = 9;
const refuseDepth = 10;
const refuseBytes = 11;

const refusals: Readonly<Record<number, string>> = {
  [refuseShape]: 'is a symlink or not a directory',
  [refuseSpecial]: 'contains a symlink or special file',
  [refuseHardLink]: 'contains a hard-linked file',
  [refuseName]: 'contains a name with a control character',
  [refuseCount]: `has more than ${maxComponentFiles} files`,
  [refuseDepth]: `has a file deeper than ${maxComponentDepth} levels`,
  [refuseBytes]: `has more than ${maxComponentBytes / 1024 / 1024} MiB`
};

/** BusyBox-only; matches regular single-linked files, skipping __pycache__ folders and *.pyc files. */
const findFiles = String.raw`\( -type d -name __pycache__ -prune \) -o \( -type f -links 1 ! -name '*.pyc' \)`;

/** Resolves /config and refuses a symlink or non-directory at custom_components or the domain dir. */
function resolveScript(domain: string): string {
  return `root=$(realpath /config 2>/dev/null) || exit 5
base=$root/custom_components
dir=$base/${shellQuote(domain)}
if [ -L "$base" ] || { [ -e "$base" ] && [ ! -d "$base" ]; }; then exit ${refuseShape}; fi
if [ -L "$dir" ] || { [ -e "$dir" ] && [ ! -d "$dir" ]; }; then exit ${refuseShape}; fi`;
}

/** Prints `HASH SIZE PATH` for every file under the dir given as $1; exit codes are the read contract. */
const manifestOfFunction = `manifest_of() {
  cd "$1" || exit 5
  if find . \\( -type d -name __pycache__ -prune \\) -o \\( ! -type d ! -type f -print -quit \\) | grep -q .; then exit ${refuseSpecial}; fi
  if find . \\( -type d -name __pycache__ -prune \\) -o \\( -type f -links +1 -print -quit \\) | grep -q .; then exit ${refuseHardLink}; fi
  lf=$(mktemp) || exit 5
  sf=$(mktemp) || exit 5
  trap 'rm -f "$lf" "$sf"' EXIT
  find . -mindepth 1 ${findFiles} -print0 > "$lf" || exit 5
  bad=0
  while IFS= read -r -d '' p; do case $p in *[[:cntrl:]]*) bad=1; break;; esac; done < "$lf"
  [ "$bad" = 0 ] || exit ${refuseName}
  [ "$(tr '\\0' '\\n' < "$lf" | wc -l)" -le ${maxComponentFiles} ] || exit ${refuseCount}
  tr '\\0' '\\n' < "$lf" | awk -F/ 'NF-1 > ${maxComponentDepth} { exit 1 }' || exit ${refuseDepth}
  if [ -s "$lf" ]; then
    xargs -0 stat -c %s < "$lf" > "$sf" || exit 5
    awk '{ s += $1 } END { exit (s > ${maxComponentBytes}) }' "$sf" || exit ${refuseBytes}
    xargs -0 sh -c 'for f; do h=$(sha256sum "$f") || exit 5; s=$(stat -c %s "$f") || exit 5; h=\${h#\\\\}; printf "%s %s %s\\n" "\${h%% *}" "$s" "\${f#./}"; done' _ < "$lf" || exit 5
  fi
}`;

function manifestScript(domain: string): string {
  return `${resolveScript(domain)}
printf 'root %s\n' "$root"
if [ ! -e "$dir" ]; then
  anc=$base
  [ -e "$anc" ] || anc=$root
  if [ -d "$anc" ] && [ -x "$anc" ]; then exit ${absent}; else exit 5; fi
fi
${manifestOfFunction}
manifest_of "$dir"`;
}

/** Streams the component tree as an uncompressed tar on stdout; same resolve/refuse contract, 4 = absent. */
function exportScript(domain: string): string {
  return `${resolveScript(domain)}
[ -e "$dir" ] || exit ${absent}
cd "$dir" || exit 5
exec tar -cf - --exclude=__pycache__ --exclude='*.pyc' .`;
}

/** The write script's exit code for a live tree that no longer matches the caller's guard. */
const guardMismatch = 20;
/** The write script's exit code when the resolved /config root is not the enrolled one. */
const routeMismatch = 21;

/**
 * Stages an uploaded tar (`manifest` lines plus `files/<path>` payloads) and swaps
 * its files into the component dir, but only when the live tree still equals the
 * expected state: `absent` or a manifest hash. Each moved file prints `moved <path>`.
 * A `remove` entry lists live files to delete after the moves (`removed <path>` each);
 * a `purge` entry finishes by removing the whole component dir with rmdir only.
 */
function writeScript(domain: string, expected: 'absent' | string, expectedRoot?: string): string {
  return `${resolveScript(domain)}
if [ -n ${shellQuote(expectedRoot ?? '')} ] && [ "$root" != ${shellQuote(expectedRoot ?? '')} ]; then exit ${routeMismatch}; fi
mkdir -p "$base" || exit 5
stage=$(mktemp -d "$base/.hactl-stage-XXXXXX") || exit 5
trap 'rm -rf "$stage"' EXIT
tar -xf - -C "$stage" || exit 5
if [ -s "$stage/manifest" ]; then
  ( cd "$stage/files" && sha256sum -cs "$stage/manifest" ) || exit 5
fi
${manifestOfFunction}
if [ ${shellQuote(expected)} = absent ]; then
  [ -e "$dir" ] && exit ${guardMismatch}
else
  [ -e "$dir" ] || exit ${guardMismatch}
  live=$(manifest_of "$dir")
  rc=$?
  [ "$rc" -eq 0 ] || exit "$rc"
  livehash=$(printf '%s\\n' "$live" | sed 's/^\\([0-9a-f][0-9a-f]*\\) [0-9][0-9]* /\\1  /' | LC_ALL=C sort -k2 | sha256sum | cut -d' ' -f1)
  [ "$livehash" = ${shellQuote(expected)} ] || exit ${guardMismatch}
fi
while IFS= read -r line; do
  p=\${line#*  }
  mkdir -p "$dir/$(dirname "./$p")" || exit 5
  mv -f "$stage/files/$p" "$dir/$p" || exit 5
  printf 'moved %s\\n' "$p"
done < "$stage/manifest"
if [ -f "$stage/remove" ]; then
  while IFS= read -r p; do
    rm -f -- "$dir/$p"
    printf 'removed %s\\n' "$p"
    d=\${p%/*}
    while [ "$d" != "$p" ] && [ -d "$dir/$d" ]; do
      if find "$dir/$d" -mindepth 1 -maxdepth 1 ! -name __pycache__ -print -quit | grep -q .; then break; fi
      rm -rf "$dir/$d/__pycache__" 2>/dev/null
      rmdir "$dir/$d" 2>/dev/null || break
      prev=$d
      d=\${d%/*}
      [ "$d" = "$prev" ] && break
    done
  done < "$stage/remove"
fi
if [ -f "$stage/purge" ]; then
  find "$dir" -type d -name __pycache__ -exec rm -rf {} + 2>/dev/null || true
  find "$dir" -type f -name '*.pyc' -exec rm -f {} + 2>/dev/null || true
  find "$dir" -depth -mindepth 1 -type d -exec rmdir {} \\; 2>/dev/null || true
  rmdir "$dir" 2>/dev/null || exit 5
fi
exit 0`;
}

/** Reads the remote component manifest in one SSH call. */
export async function remoteManifest(
  ssh: SshRunner,
  scope: ComponentScope,
  domain: string
): Promise<ComponentManifest> {
  const result = await runRemote(ssh, scope.target, remoteCommand(scope, manifestScript(domain)));
  const describe = `custom_components/${domain} on ${scope.target}`;
  const stdout = result.stdout.toString('utf8');
  if (result.code === absent) {
    const root = parseRoot(stdout);
    return { absent: true, ...(root === undefined ? {} : { root }) };
  }
  const refusal = refusals[result.code];
  if (refusal !== undefined) {
    throw new HaError(`${describe} ${refusal}`);
  }
  if (result.code !== 0) {
    const detail = result.stderr.trim();
    throw new HaError(
      `could not inspect ${describe}${detail === '' ? '' : `: ${detail}`}`,
      'Check that the SSH route can read the Home Assistant configuration folder.'
    );
  }
  return parseManifest(stdout, describe);
}

/** Reads a local component tree with the same exclusions, refusals and bounds as the remote side. */
export async function localManifest(root: string): Promise<ComponentManifest> {
  const fail = (message: string): UsageError =>
    new UsageError(`component source ${root}: ${message}`);
  let stat;
  try {
    stat = await lstat(root);
  } catch (exc) {
    if ((exc as NodeJS.ErrnoException).code === 'ENOENT') {
      return { absent: true };
    }
    throw fail(errorMessage(exc));
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw fail('is a symlink or not a directory');
  }
  const files: { readonly path: string; readonly size: number; readonly full: string }[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir);
    } catch (exc) {
      throw fail(errorMessage(exc));
    }
    await Promise.all(
      entries.map(async (name) => {
        if (controlChar.test(name)) {
          throw fail(`name ${JSON.stringify(name)} contains a control character`);
        }
        const childRel = rel === '' ? name : `${rel}/${name}`;
        const child = join(dir, name);
        let entry;
        try {
          entry = await lstat(child);
        } catch (exc) {
          throw fail(errorMessage(exc));
        }
        if (entry.isSymbolicLink()) {
          throw fail(`contains a symlink: ${childRel}`);
        }
        if (entry.isDirectory()) {
          if (name !== '__pycache__') {
            await walk(child, childRel);
          }
        } else if (entry.isFile()) {
          if (entry.nlink > 1) {
            throw fail(`contains a hard-linked file: ${childRel}`);
          }
          if (!name.endsWith('.pyc')) {
            files.push({ path: childRel, size: entry.size, full: child });
          }
        } else {
          throw fail(`contains a special file: ${childRel}`);
        }
      })
    );
  };
  await walk(root, '');
  const violation = boundViolation(files);
  if (violation !== undefined) {
    throw fail(`has ${violation}`);
  }
  return buildManifest(
    await Promise.all(
      files.map(async (file) => ({
        path: file.path,
        size: file.size,
        sha256: sha256(await readFile(file.full))
      }))
    )
  );
}

export const describeComponent = (scope: ComponentScope, domain: string): string =>
  `custom_components/${domain} on ${scope.target}`;

export const componentBytesManifest = (entries: readonly TarEntry[]): ComponentFile[] =>
  entries.map((entry) => ({
    path: entry.path,
    size: entry.bytes.length,
    sha256: sha256(entry.bytes)
  }));

export const sameComponentFiles = (
  a: readonly ComponentFile[],
  b: readonly ComponentFile[]
): boolean => {
  if (a.length !== b.length) return false;
  const hashes = new Map(a.map((file) => [file.path, file.sha256]));
  return b.every((file) => hashes.get(file.path) === file.sha256);
};

/** Streams the tree as tar and parses it; exit codes map to the same refusals as remoteManifest. */
export async function fetchComponentTree(
  ssh: SshRunner,
  scope: ComponentScope,
  domain: string
): Promise<TarEntry[]> {
  const result = await runRemote(ssh, scope.target, remoteCommand(scope, exportScript(domain)));
  if (result.code !== 0) {
    if (result.code === absent) {
      throw new NotFoundError(`${describeComponent(scope, domain)} is not present`);
    }
    const detail = result.stderr.trim();
    throw new HaError(
      `could not export ${describeComponent(scope, domain)}${detail === '' ? '' : `: ${detail}`}`
    );
  }
  try {
    return parseTar(result.stdout);
  } catch (exc) {
    if (exc instanceof TarError) {
      throw new HaError(
        `the export of ${describeComponent(scope, domain)} was invalid: ${exc.message}`
      );
    }
    throw exc;
  }
}

export interface ComponentDiff {
  readonly added: string[];
  readonly changed: string[];
  readonly unchanged: number;
  readonly omitted: string[];
}

export function diffManifests(desired: ComponentManifest, live: ComponentManifest): ComponentDiff {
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

const progressLines = (stdout: Buffer, verb: string): Set<string> =>
  new Set(
    stdout
      .toString('utf8')
      .split('\n')
      .filter((line) => line.startsWith(`${verb} `))
      .map((line) => line.slice(verb.length + 1))
  );

interface FileOutcome {
  readonly verified: string[];
  readonly unknown: string[];
  readonly untouched: string[];
}

interface WriteOutcome extends FileOutcome {
  readonly removed: FileOutcome;
}

/** Reports how far an ambiguous write got, per file: read-back result wins, else the printed lines. */
function classifyWrite(
  written: readonly string[],
  removed: readonly string[],
  desired: ComponentManifest,
  live: ComponentManifest,
  moved: ReadonlySet<string>,
  removedLines: ReadonlySet<string>,
  back: ComponentManifest | undefined
): WriteOutcome {
  const outcome: WriteOutcome = {
    verified: [],
    unknown: [],
    untouched: [],
    removed: { verified: [], unknown: [], untouched: [] }
  };
  if (back === undefined) {
    return {
      verified: [],
      unknown: [...written],
      untouched: [],
      removed: { verified: [], unknown: [...removed], untouched: [] }
    };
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
  for (const path of removed) {
    if (!backByPath.has(path)) {
      outcome.removed.verified.push(path);
    } else if (!removedLines.has(path)) {
      outcome.removed.untouched.push(path);
    } else {
      outcome.removed.unknown.push(path);
    }
  }
  return outcome;
}

interface TransferResult {
  readonly code: number;
  readonly stdout: Buffer;
  readonly stderr: string;
}

/**
 * One SSH call carrying a tar of `manifest` (`<sha256>  <path>` lines) plus `files/<path>`;
 * the remote script stages, verifies, rechecks the guard and moves each file into place.
 * `remove` lists live paths to delete afterwards; `purge` removes the whole component dir.
 */
async function transferComponent(
  ssh: SshRunner,
  scope: ComponentScope,
  domain: string,
  desired: ComponentManifest,
  bytes: ReadonlyMap<string, Buffer>,
  removed: readonly string[],
  purge: boolean,
  expected: 'absent' | string,
  expectedRoot: string | undefined,
  mtimeSeconds: number
): Promise<TransferResult> {
  const desiredByPath = new Map(
    (desired.absent ? [] : desired.files).map((file) => [file.path, file])
  );
  const written = [...bytes.keys()];
  const manifest = Buffer.from(
    written.map((path) => `${desiredByPath.get(path)?.sha256 as string}  ${path}`).join('\n') +
      (written.length === 0 ? '' : '\n'),
    'utf8'
  );
  // A real mtime invalidates stale __pycache__ bytecode, which Python validates by source mtime.
  const archive = tarBytes(
    [
      { path: 'manifest', bytes: manifest },
      ...(removed.length === 0
        ? []
        : [{ path: 'remove', bytes: Buffer.from(removed.join('\n') + '\n', 'utf8') }]),
      ...(purge ? [{ path: 'purge', bytes: Buffer.alloc(0) }] : []),
      ...written.map((path) => ({ path: `files/${path}`, bytes: bytes.get(path)! }))
    ],
    mtimeSeconds
  );
  return ssh(
    scope.target,
    remoteCommand(scope, writeScript(domain, expected, expectedRoot)),
    archive
  );
}

export interface ComponentPush {
  readonly ssh: SshRunner;
  readonly scope: ComponentScope;
  readonly domain: string;
  /** `{absent: true}` purges the whole live tree. */
  readonly desired: ComponentManifest;
  /** Read after the backup, before the guard resolves: the bytes of added + changed files. */
  readonly bytes: () => Promise<ReadonlyMap<string, Buffer>>;
  readonly live: ComponentManifest;
  /** Without it, files live but missing from desired are left alone; an absent desired always purges. */
  readonly removeOmitted?: boolean;
  /** The remote guard; a thunk may re-read live after the backup is saved. */
  readonly expected: 'absent' | string | (() => Promise<'absent' | string>);
  readonly expectedRoot?: string | undefined;
  readonly now: Date;
  /**
   * Called with the live bytes of replaced and removed files before the write.
   * Returns the backup's reference for the unverified message, or undefined.
   */
  readonly saveBackup?:
    | ((
        backedUp: ReadonlyMap<string, Buffer>,
        removed: readonly string[]
      ) => Promise<string | undefined>)
    | undefined;
  readonly beforeDispatch?: (() => Promise<void>) | undefined;
  readonly unverifiedHint: string;
}

export type ComponentPushResult =
  | {
      readonly type: 'verified';
      /** null when the push purged the component. */
      readonly hash: string | null;
      readonly added: readonly string[];
      readonly changed: readonly string[];
      readonly removed: readonly string[];
      readonly backup?: string | undefined;
    }
  | { readonly type: 'refused'; readonly error: unknown; readonly mismatch?: 'route' | 'guard' }
  | { readonly type: 'unverified'; readonly outcome: WriteOutcome; readonly error: HaError };

/**
 * The guarded push shared by apply and sync: fetch replaced bytes for the optional
 * backup callback, then one staged remote write, read back and classify. Nothing
 * before dispatch throws: pre-dispatch failures return 'refused', post-dispatch
 * ambiguity 'unverified'.
 */
export async function pushComponent(args: ComponentPush): Promise<ComponentPushResult> {
  const { ssh, scope, domain, desired, live } = args;
  const describe = describeComponent(scope, domain);
  const diff = diffManifests(desired, live);
  const written = [...diff.added, ...diff.changed];
  const removed = args.removeOmitted === true || desired.absent ? diff.omitted : [];
  let expected: 'absent' | string;
  let bytes: ReadonlyMap<string, Buffer>;
  let backup: string | undefined;
  try {
    const backedUp = new Map<string, Buffer>();
    if (diff.changed.length > 0 || removed.length > 0) {
      const entries = await fetchComponentTree(ssh, scope, domain);
      if (manifestHash(componentBytesManifest(entries)) !== (live.absent ? '' : live.hash)) {
        throw new ConflictError(`${describe} changed while its files were read`);
      }
      for (const entry of entries) {
        if (diff.changed.includes(entry.path) || removed.includes(entry.path)) {
          backedUp.set(entry.path, entry.bytes);
        }
      }
    }
    backup = await args.saveBackup?.(backedUp, removed);
    bytes = await args.bytes();
    expected = typeof args.expected === 'function' ? await args.expected() : args.expected;
    await args.beforeDispatch?.();
  } catch (error) {
    return { type: 'refused', error };
  }
  const result = await transferComponent(
    ssh,
    scope,
    domain,
    desired,
    bytes,
    removed,
    desired.absent,
    expected,
    args.expectedRoot,
    Math.floor(args.now.getTime() / 1000)
  );
  if (result.code === routeMismatch || result.code === guardMismatch) {
    return {
      type: 'refused',
      mismatch: result.code === routeMismatch ? 'route' : 'guard',
      error: new ConflictError(
        result.code === routeMismatch
          ? 'the config route changed since enrollment. Re-enroll with `hactl sync enroll <context> <url> --replace`'
          : `${describe} changed between the check and the write`
      )
    };
  }
  const back = await remoteManifest(args.ssh, scope, domain).catch(() => undefined);
  const verified =
    result.code === 0 &&
    back !== undefined &&
    (desired.absent ? back.absent : !back.absent && back.hash === desired.hash);
  if (verified) {
    return {
      type: 'verified',
      hash: desired.absent ? null : desired.hash,
      added: diff.added,
      changed: diff.changed,
      removed,
      backup
    };
  }
  const outcome = classifyWrite(
    written,
    removed,
    desired,
    live,
    progressLines(result.stdout, 'moved'),
    progressLines(result.stdout, 'removed'),
    back
  );
  const list = (name: string, paths: readonly string[]) =>
    `${name}: ${paths.length === 0 ? 'none' : paths.join(', ')}`;
  const removedPart =
    removed.length === 0
      ? ''
      : ` ${list('Removed verified', outcome.removed.verified)}. ${list(
          'Removed unknown',
          outcome.removed.unknown
        )}. ${list('Removed untouched', outcome.removed.untouched)}`;
  return {
    type: 'unverified',
    outcome,
    error: new HaError(
      `push of "${domain}" did not verify. ${list('Verified', outcome.verified)}. ${list(
        'Unknown',
        outcome.unknown
      )}. ${list('Untouched', outcome.untouched)}.${removedPart}${
        backup === undefined ? '' : ` Backup "${backup}"`
      }`,
      args.unverifiedHint
    )
  };
}

/** The verified push result; guard refusals become ConflictError with `guardHint`, others rethrow. */
export function requireVerified(
  result: ComponentPushResult,
  guardHint: string
): Extract<ComponentPushResult, { type: 'verified' }> {
  if (result.type === 'refused') {
    const error = result.error as Error;
    throw result.mismatch === 'guard' && error instanceof ConflictError
      ? new ConflictError(error.message, guardHint)
      : error;
  }
  if (result.type === 'unverified') throw result.error;
  return result;
}

/** Writes `files` to a hidden sibling, verifies the tree against `hash`, then moves it to `target`. */
export async function writeComponentTree(
  target: string,
  files: ReadonlyMap<string, Buffer>,
  hash: string,
  existing: 'replace' | Error
): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const temp = await mkdtemp(join(dirname(target), `.hactl-tree-${basename(target)}-`));
  try {
    await Promise.all(
      [...files.entries()].map(async ([path, bytes]) => {
        const file = join(temp, ...path.split('/'));
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, bytes);
      })
    );
    const written = await localManifest(temp);
    if (written.absent || written.hash !== hash) {
      throw new HaError('the exported files did not match the remote manifest');
    }
    if (await pathExists(target)) {
      if (existing !== 'replace') throw existing;
      const trash = `${temp}-old`;
      await rename(target, trash);
      try {
        await rename(temp, target);
      } catch (error) {
        await rename(trash, target);
        throw error;
      }
      await rm(trash, { recursive: true, force: true });
    } else {
      await rename(temp, target);
    }
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
}

/** Prints each directory name directly under custom_components, one per line. */
const listScript = `root=$(realpath /config 2>/dev/null) || exit 5
base=$root/custom_components
if [ -L "$base" ] || { [ -e "$base" ] && [ ! -d "$base" ]; }; then exit ${refuseShape}; fi
[ -d "$base" ] || exit 0
cd "$base" || exit 5
find . -mindepth 1 -maxdepth 1 -type d ! -name '.*' -print | sed 's|^\\./||'`;

/** The domain directories under custom_components, sorted. */
export async function listComponentDomains(
  ssh: SshRunner,
  scope: ComponentScope
): Promise<string[]> {
  const result = await runRemote(ssh, scope.target, remoteCommand(scope, listScript));
  if (result.code !== 0) {
    const detail = result.stderr.trim();
    throw new HaError(
      `could not list custom_components on ${scope.target}${detail === '' ? '' : `: ${detail}`}`
    );
  }
  return result.stdout
    .toString('utf8')
    .split('\n')
    .filter((line) => line !== '')
    .sort();
}

/** The integration-entry check blocking a component delete. */
const componentDeleteBlock = async (session: HaSession, domain: string): Promise<void> => {
  const using = (await readHa(session, 'configEntries'))
    .filter((entry) => entry.domain === domain)
    .map((entry) => entry.entry_id)
    .sort();
  if (using.length > 0) {
    throw new ConflictError(
      `an integration entry still uses component "${domain}": ${using.join(', ')}`,
      `Remove it with \`hactl apply integration ${using[0]} --delete\`.`
    );
  }
};

interface ComponentInput {
  readonly dir: string;
  readonly manifest: PresentManifest;
}

interface ComponentLive {
  readonly scope: ComponentScope;
  readonly manifest: PresentManifest;
}

const formOf = (manifest: PresentManifest): unknown => ({ files: manifest.files });

export const componentApplyAdapter: KindAdapter = {
  kind: 'component',
  input: 'dir',
  canCreate: true,
  canDelete: true,
  session: 'delete',

  checkId(id) {
    if (!componentDomainPattern.test(id)) {
      throw new UsageError(
        `"${id}" is not a component domain: it must match ${componentDomainPattern.source}`
      );
    }
  },

  async readLive({ context, active }, id) {
    const scope = componentScope(active.context);
    const manifest = await remoteManifest(context.ssh, scope, id);
    if (manifest.absent) {
      return { absent: true };
    }
    return {
      absent: false,
      form: formOf(manifest),
      hash: manifest.hash,
      raw: { scope, manifest } satisfies ComponentLive
    };
  },

  async prepare(_env, _id, input) {
    const { manifest } = input as ComponentInput;
    return { form: formOf(manifest), write: input, refs: [] };
  },

  async check({ session }, id, operation) {
    if (operation === 'delete') {
      await componentDeleteBlock(session!, id);
    }
  },

  async diff(_env, live, desired) {
    const liveManifest = live.absent
      ? ({ absent: true } satisfies ComponentManifest)
      : (live.raw as ComponentLive).manifest;
    const desiredManifest =
      desired === undefined
        ? ({ absent: true } satisfies ComponentManifest)
        : (desired.write as ComponentInput).manifest;
    const diff = diffManifests(desiredManifest, liveManifest);
    return { added: diff.added, changed: diff.changed, removed: diff.omitted };
  },

  async write({ context, active }, id, desired, live) {
    const scope = componentScope(active.context);
    const input = desired?.write as ComponentInput | undefined;
    const manifest: ComponentManifest = input?.manifest ?? { absent: true };
    const liveManifest: ComponentManifest = live.absent
      ? { absent: true }
      : (live.raw as ComponentLive).manifest;
    const diff = diffManifests(manifest, liveManifest);
    const written = [...diff.added, ...diff.changed];
    const result = await pushComponent({
      ssh: context.ssh,
      scope,
      domain: id,
      desired: manifest,
      bytes: async () =>
        new Map(
          await Promise.all(
            written.map(
              async (path) => [path, await readFile(join(input!.dir, ...path.split('/')))] as const
            )
          )
        ),
      live: liveManifest,
      removeOmitted: true,
      expected: liveManifest.absent ? 'absent' : liveManifest.hash,
      now: context.now(),
      unverifiedHint: `Check \`hactl get components ${id}\` to see where it landed.`
    });
    const verified = requireVerified(
      result,
      `Preview it again with \`hactl apply component ${id} --dry-run\`.`
    );
    return {
      back: manifest.absent
        ? { absent: true }
        : { absent: false, form: formOf(input!.manifest), hash: verified.hash! },
      extras: { restartRequired: true }
    };
  },

  absentError: (id) => new NotFoundError(`custom_components/${id} is not present`)
};
