import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ContextDefinition } from './contexts.ts';
import { HaError, UsageError } from './errors.ts';
import { redactText } from './redact.ts';
import type { Secret } from './secret.ts';
import { requireSshTarget, runRemote, shellQuote, type SshRunner } from './ssh.ts';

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
  | { readonly absent: true }
  | { readonly absent: false; readonly hash: string; readonly files: ComponentFile[] };

/** The SSH scope a domain may be touched through; checks run before any remote call. */
export interface ComponentScope {
  readonly target: string;
  readonly install: ContextDefinition['install'];
}

export function componentScope(context: ContextDefinition, domain: string): ComponentScope {
  const target = requireSshTarget(context);
  if (!context.components?.includes(domain)) {
    throw new UsageError(
      `context "${context.name}" does not allow component "${domain}"`,
      `Allow it with \`hactl ctx set ${context.name} --component ${domain}\`.`
    );
  }
  return { target, install: context.install };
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

function buildManifest(files: readonly ComponentFile[]): ComponentManifest {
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

export const validManifestPath = (path: string): boolean =>
  path !== '' &&
  !path.startsWith('/') &&
  !path.split('/').some((part) => part === '' || part === '.' || part === '..') &&
  !controlChar.test(path);

function parseManifest(stdout: string, describe: string): ComponentManifest {
  const files: ComponentFile[] = [];
  for (const line of stdout.split('\n')) {
    if (line === '') {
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
  return buildManifest(files);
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
if [ ! -e "$dir" ]; then
  anc=$base
  [ -e "$anc" ] || anc=$root
  if [ -d "$anc" ] && [ -x "$anc" ]; then exit ${absent}; else exit 5; fi
fi
${manifestOfFunction}
manifest_of "$dir"`;
}

/** Streams the component tree as an uncompressed tar on stdout; same resolve/refuse contract, 4 = absent. */
export function exportScript(domain: string): string {
  return `${resolveScript(domain)}
[ -e "$dir" ] || exit ${absent}
cd "$dir" || exit 5
exec tar -cf - --exclude=__pycache__ --exclude='*.pyc' .`;
}

/** The write script's exit code for a live tree that no longer matches the caller's guard. */
export const guardMismatch = 20;

/**
 * Stages an uploaded tar (`manifest` lines plus `files/<path>` payloads) and swaps
 * its files into the component dir, but only when the live tree still equals the
 * expected state: `absent` or a manifest hash. Each moved file prints `moved <path>`.
 */
export function writeScript(domain: string, expected: 'absent' | string): string {
  return `${resolveScript(domain)}
mkdir -p "$base" || exit 5
stage=$(mktemp -d "$base/.hactl-stage-XXXXXX") || exit 5
trap 'rm -rf "$stage"' EXIT
tar -xf - -C "$stage" || exit 5
( cd "$stage/files" && sha256sum -cs "$stage/manifest" ) || exit 5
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
exit 0`;
}

/** Reads the remote component manifest in one SSH call. */
export async function remoteManifest(
  ssh: SshRunner,
  scope: ComponentScope,
  domain: string,
  token?: Secret
): Promise<ComponentManifest> {
  const result = await runRemote(
    ssh,
    scope.target,
    remoteCommand(scope, manifestScript(domain)),
    token
  );
  const describe = `custom_components/${domain} on ${scope.target}`;
  if (result.code === absent) {
    return { absent: true };
  }
  const refusal = refusals[result.code];
  if (refusal !== undefined) {
    throw new HaError(`${describe} ${refusal}`);
  }
  if (result.code !== 0) {
    const detail = redactText(result.stderr.trim(), token);
    throw new HaError(
      `could not inspect ${describe}${detail === '' ? '' : `: ${detail}`}`,
      'Check that the SSH route can read the Home Assistant configuration folder.'
    );
  }
  return parseManifest(result.stdout, describe);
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
    throw fail(exc instanceof Error ? exc.message : String(exc));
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
      throw fail(exc instanceof Error ? exc.message : String(exc));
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
          throw fail(exc instanceof Error ? exc.message : String(exc));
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
        sha256: createHash('sha256')
          .update(await readFile(file.full))
          .digest('hex')
      }))
    )
  );
}
