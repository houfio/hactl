import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { ApplyEnv, LiveRead } from '../apply/types.ts';
import { ConflictError, HaError, NotFoundError, UsageError } from '../core/errors.ts';
import { errorMessage, sha256 } from '../core/util.ts';
import { readHa } from '../ha/http.ts';
import { requireSshTarget, runRemote, shellQuote, type SshRunner } from '../ha/ssh.ts';
import { parseTar, tarBytes, TarError, validManifestPath, type TarEntry } from '../ha/tar.ts';
import type { HaSession } from '../ha/websocket.ts';
import type { ContextDefinition } from '../local/contexts.ts';
import { pathExists } from '../local/json-file.ts';
import { scrubBytes } from '../local/secret.ts';
import { defineKind, type GetEnv, type PullOutcome, type WriteMethods } from './kind.ts';

const componentDomainPattern = /^[a-z0-9_]+$/;

interface ComponentFile {
  /** Relative to the component root, `/`-separated. */
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}

type ComponentManifest =
  | { readonly absent: true; readonly root?: string | undefined }
  | {
      readonly absent: false;
      readonly hash: string;
      readonly files: ComponentFile[];
      readonly root?: string | undefined;
    };

type PresentManifest = ComponentManifest & { readonly absent: false };

/** The SSH scope a component tree is reached through. */
interface ComponentScope {
  readonly target: string;
  readonly install: ContextDefinition['install'];
}

function componentScope(context: ContextDefinition): ComponentScope {
  return { target: requireSshTarget(context), install: context.install };
}

/** A fixed hactl-built script runs under `sh -c` on haos, or inside the container on docker. */
function remoteCommand(scope: ComponentScope, script: string): string {
  const wrapped = `sh -c ${shellQuote(script)}`;
  return scope.install.type === 'docker'
    ? `docker exec -i ${shellQuote(scope.install.container)} ${wrapped}`
    : wrapped;
}

const byUtf8 = (a: string, b: string): number =>
  Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

/** sha256 of the `${sha256}  ${path}` lines of the files sorted by UTF-8 path order. */
function manifestHash(files: readonly ComponentFile[]): string {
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
  const root = parseRoot(stdout);
  return { ...buildManifest(files), ...(root === undefined ? {} : { root }) };
}

// Exit codes of the remote scripts: 3 = refused (stderr says why), 4 = absent, 20 = guard mismatch.
const refuse = 3;
const absent = 4;
const guardMismatch = 20;

/** BusyBox-only; matches regular files, skipping __pycache__ folders and *.pyc files. */
const findFiles = String.raw`\( -type d -name __pycache__ -prune \) -o \( -type f ! -name '*.pyc' \)`;

/** Resolves /config and refuses a symlink or non-directory at custom_components or the domain dir. */
function resolveScript(domain: string): string {
  return `root=$(realpath /config 2>/dev/null) || exit 5
base=$root/custom_components
dir=$base/${shellQuote(domain)}
if [ -L "$base" ] || { [ -e "$base" ] && [ ! -d "$base" ]; }; then echo 'is a symlink or not a directory' >&2; exit ${refuse}; fi
if [ -L "$dir" ] || { [ -e "$dir" ] && [ ! -d "$dir" ]; }; then echo 'is a symlink or not a directory' >&2; exit ${refuse}; fi`;
}

/** Prints `HASH SIZE PATH` for every file under the dir given as $1; exit 3 with stderr on refusal. */
const manifestOfFunction = `manifest_of() {
  cd "$1" || exit 5
  if find . \\( -type d -name __pycache__ -prune \\) -o \\( ! -type d ! -type f -print -quit \\) | grep -q .; then echo 'contains a symlink or special file' >&2; exit ${refuse}; fi
  lf=$(mktemp) || exit 5
  trap 'rm -f "$lf"' EXIT
  find . -mindepth 1 ${findFiles} -print0 > "$lf" || exit 5
  bad=0
  while IFS= read -r -d '' p; do case $p in *[[:cntrl:]]*) bad=1; break;; esac; done < "$lf"
  [ "$bad" = 0 ] || { echo 'contains a name with a control character' >&2; exit ${refuse}; }
  if [ -s "$lf" ]; then
    xargs -0 sh -c 'for f; do h=$(sha256sum "$f") || exit 5; s=$(stat -c %s "$f") || exit 5; h=\${h#\\\\}; printf "%s %s %s\\n" "\${h%% *}" "$s" "\${f#./}"; done' _ < "$lf" || exit 5
  fi
}`;

function manifestScript(domain: string): string {
  return `${resolveScript(domain)}
printf 'root %s\\n' "$root"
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

/** Exits ${guardMismatch} when the live tree no longer matches the hash the caller expects. */
const guardScript = (expected: 'absent' | string): string => `if [ ${shellQuote(
  expected
)} = absent ]; then
  [ -e "$dir" ] && exit ${guardMismatch}
else
  [ -e "$dir" ] || exit ${guardMismatch}
  live=$(manifest_of "$dir") || exit $?
  livehash=$(printf '%s\\n' "$live" | sed 's/^\\([0-9a-f][0-9a-f]*\\) [0-9][0-9]* /\\1  /' | LC_ALL=C sort -k2 | sha256sum | cut -d' ' -f1)
  [ "$livehash" = ${shellQuote(expected)} ] || exit ${guardMismatch}
fi`;

/**
 * Stages the uploaded tree (a `manifest` of `<sha256>  <path>` lines plus `files/<path>`
 * payloads), verifies it, rechecks the live guard and swaps it in for the component dir.
 */
function writeScript(domain: string, expected: 'absent' | string): string {
  return `${resolveScript(domain)}
mkdir -p "$base" || exit 5
stage=$(mktemp -d "$base/.hactl-stage-XXXXXX") || exit 5
trap 'rm -rf "$stage"' EXIT
tar -xf - -C "$stage" || exit 5
mkdir -p "$stage/files" || exit 5
if [ -s "$stage/manifest" ]; then
  ( cd "$stage/files" && sha256sum -cs "$stage/manifest" ) || exit 5
fi
${manifestOfFunction}
${guardScript(expected)}
old=$base/.hactl-old-$$
if [ -e "$dir" ]; then mv "$dir" "$old" || exit 5; fi
if ! mv "$stage/files" "$dir"; then
  [ ! -e "$old" ] || mv "$old" "$dir"
  exit 5
fi
[ ! -e "$old" ] || rm -rf "$old"
exit 0`;
}

/** Removes the whole component dir after the guard check. */
function deleteScript(domain: string, expected: 'absent' | string): string {
  return `${resolveScript(domain)}
${manifestOfFunction}
${guardScript(expected)}
rm -rf "$dir" || exit 5
exit 0`;
}

/** Reads the remote component manifest in one SSH call. */
async function remoteManifest(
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
  if (result.code !== 0) {
    const detail = result.stderr.trim();
    if (result.code === refuse) {
      throw new HaError(`${describe} ${detail}`);
    }
    throw new HaError(
      `could not inspect ${describe}${detail === '' ? '' : `: ${detail}`}`,
      'Check that the SSH route can read the Home Assistant configuration folder.'
    );
  }
  return parseManifest(stdout, describe);
}

/** Reads a local component tree with the same exclusions and refusals as the remote side. */
async function localManifest(root: string): Promise<ComponentManifest> {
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
        // eslint-disable-next-line no-control-regex -- Control characters in names would corrupt the line-based manifest.
        if (/[\x00-\x1f\x7f]/.test(name)) {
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

const describeComponent = (scope: ComponentScope, domain: string): string =>
  `custom_components/${domain} on ${scope.target}`;

const componentBytesManifest = (entries: readonly TarEntry[]): ComponentFile[] =>
  entries.map((entry) => ({
    path: entry.path,
    size: entry.bytes.length,
    sha256: sha256(entry.bytes)
  }));

/** Streams the tree as tar and parses it; exit 4 is absence, any other failure is ha_error. */
async function fetchComponentTree(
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

interface ComponentDiff {
  readonly added: string[];
  readonly changed: string[];
  readonly removed: string[];
}

function diffManifests(desired: ComponentManifest, live: ComponentManifest): ComponentDiff {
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
    removed: (live.absent ? [] : live.files)
      .filter((file) => !wanted.some((wantedFile) => wantedFile.path === file.path))
      .map((file) => file.path)
  };
}

/** Writes `files` to a hidden sibling, verifies the tree against `hash`, then moves it to `target`. */
async function writeComponentTree(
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
if [ -L "$base" ] || { [ -e "$base" ] && [ ! -d "$base" ]; }; then echo 'is a symlink or not a directory' >&2; exit ${refuse}; fi
[ -d "$base" ] || exit 0
cd "$base" || exit 5
find . -mindepth 1 -maxdepth 1 -type d ! -name '.*' -print | sed 's|^\\./||'`;

/** The domain directories under custom_components, sorted. */
async function listComponentDomains(ssh: SshRunner, scope: ComponentScope): Promise<string[]> {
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

/** The file form: the manifest's file list. */
interface ComponentForm {
  readonly files: readonly ComponentFile[];
}

interface ComponentLive {
  readonly scope: ComponentScope;
  readonly manifest: PresentManifest;
}

const formOf = (manifest: PresentManifest): ComponentForm => ({ files: manifest.files });

/** The tar of `manifest` plus `files/<path>` payloads the write script stages. */
async function componentTar(input: ComponentInput, mtimeSeconds: number): Promise<Buffer> {
  const manifest = Buffer.from(
    input.manifest.files.map((file) => `${file.sha256}  ${file.path}`).join('\n') +
      (input.manifest.files.length === 0 ? '' : '\n'),
    'utf8'
  );
  const payloads = await Promise.all(
    input.manifest.files.map(async (file) => ({
      path: `files/${file.path}`,
      bytes: await readFile(join(input.dir, ...file.path.split('/')))
    }))
  );
  // A real mtime invalidates stale __pycache__ bytecode, which Python validates by source mtime.
  return tarBytes([{ path: 'manifest', bytes: manifest }, ...payloads], mtimeSeconds);
}

const componentRead = async (
  env: ApplyEnv,
  id: string
): Promise<LiveRead<ComponentForm, ComponentLive>> => {
  const scope = componentScope(env.active.context);
  const manifest = await remoteManifest(env.context.ssh, scope, id);
  if (manifest.absent) {
    return { absent: true };
  }
  return {
    absent: false,
    form: formOf(manifest),
    hash: manifest.hash,
    raw: { scope, manifest } satisfies ComponentLive
  };
};

const componentWrite: WriteMethods<ComponentForm, ComponentLive, ComponentInput, ComponentInput> = {
  canCreate: true,
  canDelete: true,

  checkId(id) {
    if (!componentDomainPattern.test(id)) {
      throw new UsageError(
        `"${id}" is not a component domain: it must match ${componentDomainPattern.source}`
      );
    }
  },

  read: componentRead,

  async prepare(_env, _id, input) {
    const { manifest } = input;
    return { form: formOf(manifest), write: input, refs: [] };
  },

  async check({ session }, id, operation) {
    if (operation === 'delete') {
      await componentDeleteBlock(session, id);
    }
  },

  async diff(_env, _id, live, desired) {
    const liveManifest: ComponentManifest = live.absent ? { absent: true } : live.raw.manifest;
    const desiredManifest: ComponentManifest =
      desired === undefined ? { absent: true } : desired.write.manifest;
    return { diff: diffManifests(desiredManifest, liveManifest) };
  },

  async write({ context, active }, id, desired, live) {
    const scope = componentScope(active.context);
    const describe = describeComponent(scope, id);
    const liveManifest: ComponentManifest = live.absent ? { absent: true } : live.raw.manifest;
    const expected = liveManifest.absent ? 'absent' : liveManifest.hash;
    const result =
      desired === undefined
        ? await runRemote(
            context.ssh,
            scope.target,
            remoteCommand(scope, deleteScript(id, expected))
          )
        : await context.ssh(
            scope.target,
            remoteCommand(scope, writeScript(id, expected)),
            await componentTar(desired.write, Math.floor(context.now().getTime() / 1000))
          );
    if (result.code === guardMismatch) {
      throw new ConflictError(
        `${describe} changed between the check and the write`,
        `Preview it again with \`hactl apply component ${id} --dry-run\`.`
      );
    }
    if (result.code !== 0) {
      const detail = result.stderr.trim();
      throw new HaError(
        `writing ${describe} failed${detail === '' ? '' : `: ${detail}`}`,
        'Re-running the same apply completes it.'
      );
    }
    return { extras: { restartRequired: true } };
  }
};

/** `sync pull` of one component: mirrors the live tree into `dir` and reports the lock outcome. */
async function pullComponent(
  env: GetEnv,
  dir: string,
  id: string,
  locked: string | undefined,
  force: boolean
): Promise<PullOutcome> {
  const { context, active } = env;
  const scope = componentScope(active.context);
  const manifest = await remoteManifest(context.ssh, scope, id);
  const local = await localManifest(dir).catch(() => undefined);
  if (manifest.absent) {
    const safe = force === true || (local !== undefined && (local.absent || local.hash === locked));
    return { result: 'gone', safe };
  }
  // A matching manifest skips the tree fetch entirely.
  if (local !== undefined && !local.absent && local.hash === manifest.hash) {
    return { result: 'pull', hash: manifest.hash };
  }
  const edited =
    local === undefined || (!local.absent && (locked === undefined || local.hash !== locked));
  if (edited && force !== true) {
    return { result: 'skip' };
  }
  const entries = await fetchComponentTree(context.ssh, scope, id);
  if (manifestHash(componentBytesManifest(entries)) !== manifest.hash) {
    throw new ConflictError(`component "${id}" changed while it was being exported`);
  }
  const files = entries.map((entry) => ({
    path: entry.path,
    bytes: scrubBytes(entry.bytes, active.token)
  }));
  await writeComponentTree(
    dir,
    new Map(files.map((entry) => [entry.path, entry.bytes])),
    manifestHash(componentBytesManifest(files)),
    'replace'
  );
  return { result: 'pull', hash: manifest.hash };
}

export const component = defineKind({
  name: 'component',
  plural: 'components',
  get: {
    ssh: true,
    brief: 'List installed custom components, or show the file manifest of one',
    notice: 'Requires SSH. Use the component domain, not an integration entry ID.',
    help: `Without a domain, prints a JSON array sorted by "id" of the domain directories
under custom_components on the instance, or [] if none exist. With a domain,
prints { "id", "hash", "files" }: "files" is the sorted manifest of
{ "path", "sha256" } entries, ignoring __pycache__ folders and *.pyc files, and
"hash" the SHA-256 of it — the guard for \`hactl apply
component\`. An absent domain fails with not_found.

Both reads need the context's SSH route: a context without ssh fails with
ssh_not_configured. --limit caps the list. --count prints {"count": n}. Neither
works with a domain, and they cannot be combined.`,
    examples: [`hactl get components`, `hactl get components my_integration`],
    idBrief: 'Component domain under custom_components',
    idPlaceholder: 'domain',
    check: (_flags, domain) => {
      if (domain !== undefined) {
        componentWrite.checkId(domain);
      }
    },
    list: async (env) =>
      (await listComponentDomains(env.context.ssh, componentScope(env.active.context))).map(
        (id) => ({ id })
      ),
    summary: ['id'],
    one: async (env, domain) => {
      const live = await componentRead(env, domain);
      if (live.absent) {
        throw new NotFoundError(`component "${domain}" is not installed`);
      }
      const { files } = live.form;
      return {
        id: domain,
        hash: live.hash,
        files: files.map((file) => ({ path: file.path, sha256: file.sha256 }))
      };
    }
  },
  write: {
    order: 11,
    exampleId: 'example',
    help: 'Use the custom_components domain. The directory mirrors exactly: omitted files are removed. Delete is blocked while an integration entry uses this domain. Changes return restartRequired: true; run hactl restart separately.',
    input: {
      type: 'dir',
      read: async (dir) => {
        const manifest = await localManifest(dir);
        return manifest.absent ? undefined : ({ dir, manifest } satisfies ComponentInput);
      }
    },
    usesSsh: true,
    ...componentWrite
  },
  sync: {
    folder: 'custom_components',
    representation:
      'Pull mirrors the remote directory. Push mirrors it back, removing omitted files. Restart separately after component changes.',
    order: 10,
    item: '<domain>',
    lockHash: (live) => live.hash,
    pull: pullComponent
  }
});
