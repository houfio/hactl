import { isMap, isScalar, parseDocument, visit } from 'yaml';
import { referencesOf, type ReferenceRule } from '../apply/store.ts';
import type { ApplyEnv, LiveRead } from '../apply/types.ts';
import { ConfigError, ConflictError, HaError, NotFoundError, UsageError } from '../core/errors.ts';
import type { ListFlags } from '../core/list.ts';
import { isObject, sha256 } from '../core/util.ts';
import { configRoot, configScope, remoteCommand, runRemote } from '../ha/ssh.ts';
import { inspectYaml } from '../local/evidence.ts';
import { scrubText } from '../local/secret.ts';
import { defineKind, type GetEnv, type WriteMethods } from './kind.ts';

const layout =
  'Use packages: !include_dir_named packages directly under homeassistant in configuration.yaml and an existing flat packages directory.';
const maxBytes = 1024 * 1024;
const validId = (id: string) => id !== 'secrets' && /^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(id);

function checkId(id: string) {
  if (!validId(id))
    throw new UsageError(
      'Package ID must be a lowercase HA slug other than secrets, without .yaml'
    );
}

class UnsupportedLayout extends ConfigError {}
function layoutError() {
  return new UnsupportedLayout(
    'Unsupported package layout',
    `${layout} Preview setup with hactl init packages --dry-run.`
  );
}

// Insert at a key boundary instead of serializing unrelated YAML or resolving tags.
function configuredText(bytes: Buffer): string {
  try {
    const text = decode(bytes);
    const doc = parseDocument(text, { prettyErrors: false });
    const root = doc.contents;
    const nl = text.includes('\r\n') ? '\r\n' : '\n';
    const line = 'packages: !include_dir_named packages';
    const section = `homeassistant:${nl}  ${line}`;
    if (doc.errors.length) throw layoutError();
    if (root === null && /^(?:\s*#[^\n]*\n)*\s*$/.test(text + nl))
      return text + (text && !text.endsWith('\n') ? nl : '') + section + nl;
    if (!isMap(root) || root.tag || root.has('<<')) throw layoutError();
    const ha = doc.get('homeassistant', true);
    const include = doc.getIn(['homeassistant', 'packages'], true);
    if (isMap(ha) && !ha.tag && !ha.has('<<') && ha.has('packages')) {
      if (isScalar(include) && include.tag === '!include_dir_named' && include.value === 'packages')
        return text;
      throw layoutError();
    }
    const insert = (at: number, value: string) => text.slice(0, at) + value + text.slice(at);
    if (
      isScalar(ha) &&
      ha.value === null &&
      !ha.tag &&
      !ha.anchor &&
      !ha.source &&
      ha.range &&
      !root.flow
    ) {
      const end = text.indexOf('\n', ha.range[0]);
      return end < 0 ? text + nl + '  ' + line : insert(end + 1, '  ' + line + nl);
    }
    if (root.has('homeassistant') && !isMap(ha)) throw layoutError();
    const map = isMap(ha) ? ha : root;
    if (map.tag || map.anchor || map.has('<<') || !map.range) throw layoutError();
    const at = map.range[0];
    if (map.flow) {
      if (text[at] !== '{') throw layoutError();
      return insert(
        at + 1,
        (map === root ? `homeassistant: {${line}}` : line) + (map.items.length ? ', ' : '')
      );
    }
    const indent = text.slice(text.lastIndexOf('\n', at - 1) + 1, at).replace(/^\uFEFF/, '');
    if (!/^ *$/.test(indent)) throw layoutError();
    return insert(
      at,
      (map === root ? `homeassistant:${nl}${indent}  ${line}` : line) + nl + indent
    );
  } catch {
    throw layoutError();
  }
}

function decode(bytes: Buffer) {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

const haTags = [
  '!secret',
  '!include',
  '!include_dir_named',
  '!include_dir_merge_named',
  '!include_dir_list',
  '!include_dir_merge_list'
].map((tag) => ({ tag, resolve: (value: string) => value }));

function packageDocument(bytes: Buffer) {
  if (bytes.length > maxBytes) throw new UsageError(`Package source exceeds ${maxBytes} bytes`);
  try {
    const source = decode(bytes);
    const doc = parseDocument(source, {
      customTags: haTags,
      prettyErrors: false,
      uniqueKeys: true
    });
    if (doc.errors.length || doc.warnings.length || !isMap(doc.contents)) throw new Error();
    let count = 0;
    visit(doc, {
      Node(_, node, path) {
        if (++count > 50000 || path.length > 64) throw new Error();
        if (
          'tag' in node &&
          node.tag?.startsWith('!') &&
          (!isScalar(node) || !haTags.some((t) => t.tag === node.tag))
        )
          throw new Error();
      }
    });
    doc.toJS({ maxAliasCount: 50 });
    return { source, doc };
  } catch {
    throw new UsageError(
      'Expected one UTF-8 YAML mapping with unique keys, valid HA tags and bounded nesting'
    );
  }
}

const config = `${configRoot}
cd "$root" || exit 5
[ -f configuration.yaml ] && [ ! -L configuration.yaml ] || exit 3`;

const flat = `cd packages || exit 3
[ -r . ] && [ -x . ] || exit 5
for f in * .[!.]* ..?*; do
  [ ! -L "$f" ] || exit 3
  [ -e "$f" ] || continue
  [ -f "$f" ] || exit 3
  case "$f" in
    *.yaml)
      id=\${f%.yaml}
      case "$id" in ''|secrets|_*|*_|*__*|*[!a-z0-9_]*) exit 3;; esac
      if [ "$listing" = yes ]; then printf '%s\\n' "$id"; fi;;
  esac
done`;

async function remote(env: ApplyEnv, script: string, input?: Buffer) {
  const scope = configScope(env.active.context);
  const result = await runRemote(
    env.context.ssh,
    scope.target,
    remoteCommand(scope, script),
    input
  );
  if (result.code === 3) throw layoutError();
  if (result.code === 20)
    throw new ConflictError(
      'Package or configuration changed during the operation',
      'Inspect the current package and preview again.'
    );
  if (result.code !== 0)
    throw new HaError('Package SSH operation failed', 'Inspect the remote file before retrying.');
  return result.stdout;
}

async function mainConfig(env: ApplyEnv) {
  return remote(
    env,
    `${config}
[ "$(wc -c < configuration.yaml)" -le ${maxBytes} ] || exit 3
cat configuration.yaml`
  );
}

function guardedConfig(bytes: Buffer) {
  return `${config}
hash() { value=$(sha256sum < "$1") || return 5; printf '%s' "\${value%% *}"; }
unchanged() {
  [ ! -L "$root/configuration.yaml" ] && [ "$(hash "$root/configuration.yaml")" = ${sha256(bytes)} ] || exit 20
}
unchanged`;
}

async function directory(env: ApplyEnv) {
  const bytes = await mainConfig(env);
  if (configuredText(bytes) !== decode(bytes)) throw layoutError();
  return `${guardedConfig(bytes)}
layout_ok() {
  unchanged
  [ ! -L "$root/packages" ] && [ -d "$root/packages" ] || exit 3
}
layout_ok
${flat}`;
}

export async function initPackages(env: ApplyEnv, dryRun: boolean) {
  const original = await mainConfig(env);
  const next = Buffer.from(configuredText(original));
  const addInclude = !next.equals(original);
  if (next.length > maxBytes || configuredText(next) !== decode(next)) throw layoutError();
  const guard = guardedConfig(original);
  const state = await remote(
    env,
    `${guard}
[ ! -L packages ] || exit 3
if [ ! -e packages ]; then printf missing; exit 0; fi
${flat}
printf present`
  );
  const createDirectory = state.toString() === 'missing';
  if (!createDirectory && state.toString() !== 'present') throw layoutError();
  const changed = addInclude || createDirectory;
  const result = { operation: changed ? 'init' : 'noop', createDirectory, addInclude };
  if (dryRun || !changed) return result;

  const output = await remote(
    env,
    `${guard}
umask 077
${
  addInclude
    ? `tmp=$(mktemp .hactl-config-XXXXXXXX) || exit 5
trap 'rm -f "$tmp"' EXIT
cp -p configuration.yaml "$tmp" || exit 5
cat > "$tmp" || exit 5
[ "$(hash "$tmp")" = ${sha256(next)} ] || exit 5`
    : ''
}
unchanged
${createDirectory ? 'mkdir packages || exit 20' : ''}
[ ! -L packages ] || exit 3
(${flat}) || exit 3
${
  addInclude
    ? `backup=$(mktemp configuration.yaml.hactl-backup-XXXXXXXX) || exit 5
cat configuration.yaml > "$backup" || exit 5
[ "$(hash "$backup")" = ${sha256(original)} ] || exit 20
unchanged
mv -f "$tmp" configuration.yaml || exit 5
printf '%s' "$backup"`
    : ''
}`,
    addInclude ? next : undefined
  );
  const backup = output.toString();
  if (addInclude && !/^configuration\.yaml\.hactl-backup-[a-zA-Z0-9]+$/.test(backup))
    throw new HaError('Unexpected configuration backup path');
  if (!(await mainConfig(env)).equals(next))
    throw new ConflictError('Configuration changed during initialization');
  await remote(env, `${guardedConfig(next)}\n[ ! -L packages ] || exit 3\n${flat}`);
  return {
    ...result,
    backup: addInclude ? backup : undefined,
    verified: true,
    restartRequired: true
  };
}

async function readPackage(env: ApplyEnv, id: string, guard?: string) {
  checkId(id);
  const bytes = await remote(
    env,
    `${guard ?? (await directory(env))}
if [ ! -e ${id}.yaml ]; then printf '0'; exit 0; fi
[ "$(wc -c < ${id}.yaml)" -le ${maxBytes} ] || exit 5
printf '1'
cat ${id}.yaml`
  );
  if (bytes.equals(Buffer.from('0'))) return undefined;
  if (bytes[0] !== 0x31) throw new HaError('Unexpected package response');
  const data = bytes.subarray(1);
  return {
    data,
    metadata: { id, path: `packages/${id}.yaml`, size: data.length, hash: sha256(data) }
  };
}

function sourceText(data: Buffer) {
  try {
    return decode(data);
  } catch {
    throw new HaError('Remote package is not UTF-8');
  }
}

async function livePackage(
  env: ApplyEnv,
  id: string,
  guard?: string
): Promise<LiveRead<string, string>> {
  const item = await readPackage(env, id, guard);
  if (!item) return { absent: true };
  const source = sourceText(item.data);
  return { absent: false, form: source, raw: source, hash: item.metadata.hash };
}

const metadata = (source: string) => ({ size: Buffer.byteLength(source), hash: sha256(source) });

const packageWrite: WriteMethods<string, string, string, string> = {
  canCreate: true,
  canDelete: true,
  checkId,
  read: livePackage,
  async prepare(_id, source) {
    return { form: source, write: source, refs: [] };
  },
  async diff(_env, _id, live, desired) {
    return {
      diff: {
        live: live.absent ? undefined : metadata(live.form),
        local: desired ? metadata(desired.form) : undefined
      }
    };
  },
  async write(env, id, desired, live) {
    checkId(id);
    const bytes = desired && Buffer.from(desired.write);
    const stage = bytes
      ? `umask 077
tmp=$(mktemp .hactl-XXXXXXXX) || exit 5
trap 'rm -f "$tmp"' EXIT
cat > "$tmp" || exit 5
[ "$(hash "$tmp")" = ${sha256(bytes)} ] || exit 5`
      : '';
    // Work relative to the opened directory and recheck its identity after transfer.
    await remote(
      env,
      `${await directory(env)}
${stage}
layout_ok
[ "$root/packages" -ef . ] || exit 20
file=${id}.yaml
[ ! -L "$file" ] || exit 20
${live.absent ? '[ ! -e "$file" ]' : `[ -f "$file" ] && [ "$(hash "$file")" = ${live.hash} ]`} || exit 20
${bytes ? 'mv -f "$tmp" "$file"' : 'rm "$file"'} || exit 5`,
      bytes
    );
    return { extras: { restartRequired: true } };
  }
};

interface PackageFlags extends ListFlags {
  readonly source?: boolean;
}
const activation =
  'Changes report restartRequired: true. Verification checks the file only. Run hactl check --strict before a separate hactl restart.';

const inventory = async (env: ApplyEnv) => {
  const guard = await directory(env);
  const data = await remote(env, `listing=yes\n${guard}`);
  const ids = data.toString().split('\n').filter(Boolean);
  if (!ids.every(validId)) throw layoutError();
  return { guard, items: ids.sort().map((id) => ({ id })) };
};

const sourceDocuments = {
  potentialProviders(body: unknown) {
    if (!isObject(body)) return [];
    const ids: string[] = [];
    for (const [section, value] of Object.entries(body)) {
      const domain = section.split(' ')[0];
      if (
        domain &&
        /^(input_(boolean|button|datetime|number|select|text)|counter|timer|script|group|utility_meter)$/.test(
          domain
        ) &&
        isObject(value)
      ) {
        for (const key of Object.keys(value)) ids.push(`${domain}.${key}`);
      }
      if (domain === 'template')
        for (const group of Array.isArray(value) ? value : [value]) {
          if (!isObject(group)) continue;
          for (const entries of Object.values(group)) {
            for (const entry of Array.isArray(entries) ? entries : [entries]) {
              if (!isObject(entry)) continue;
              const explicit = entry['default_entity_id'];
              if (typeof explicit === 'string') ids.push(explicit);
            }
          }
        }
    }
    return ids.flatMap((id) =>
      id.startsWith('script.')
        ? [
            { kind: 'entity', id },
            { kind: 'service', id }
          ]
        : [{ kind: 'entity', id }]
    );
  },
  inspect(bytes: Buffer) {
    const { source, doc } = packageDocument(bytes);
    const result = inspectYaml(source, doc);
    if (isObject(result.body))
      for (const key of Object.keys(result.body)) {
        if (!/^(automation|script|scene|template)(?: |$)/.test(key)) {
          result.skipped.push({ path: key, reason: 'unsupported_section' });
        }
      }
    return result;
  },
  references(body: unknown, rules: Readonly<Record<string, ReferenceRule>>) {
    if (!isObject(body)) return [];
    return Object.entries(body).flatMap(([key, value]) => {
      if (!/^(automation|script|scene|template)(?: |$)/.test(key)) return [];
      const refs = referencesOf(value, rules, key);
      if (/^scene(?: |$)/.test(key) && Array.isArray(value))
        value.forEach((scene, i) => {
          if (isObject(scene) && isObject(scene['entities'])) {
            for (const ref of referencesOf({ entity_id: Object.keys(scene['entities']) }, rules))
              refs.push({ ...ref, path: `${key}[${i}].entities.${ref.id}` });
          }
        });
      return refs;
    });
  },
  async list(env: GetEnv) {
    if (!env.active.context.ssh) return 'ssh_not_configured';
    try {
      const { items, guard } = await inventory(env);
      return items.map(({ id }) => ({
        id,
        file: `packages/${id}.yaml`,
        async load() {
          const item = await readPackage(env, id, guard);
          if (!item) throw new ConflictError(`Package "${id}" disappeared during scan`);
          return item.data;
        }
      }));
    } catch (error) {
      if (error instanceof UnsupportedLayout) return 'unsupported_layout';
      throw error;
    }
  }
};

export const packageKind = defineKind({
  name: 'package',
  sourceDocuments,
  get: {
    ssh: true,
    brief: 'List YAML packages or inspect one source file',
    notice: 'Requires SSH. Package IDs are filenames without .yaml.',
    examples: ['hactl get package', 'hactl get package heating --source'],
    help: `${layout} No links, nested directories or reserved secrets.yaml. Use lowercase slugs without extensions. List returns sorted { id } objects; --count returns {"count": n} and --limit caps the list. One ID returns { id, path, size, hash } with config-relative path, byte count and SHA-256, or not_found.

--source requires one ID and no list flags. It preserves comments, HA tags and line endings without adding a newline. No lock is created. Export fails if token redaction would change the source. Review for secrets. See hactl apply package --help.`,
    idBrief: 'Package ID',
    flags: {
      source: { type: 'switch', brief: 'Print exact UTF-8 YAML instead of JSON (requires an ID)' }
    },
    check: (flags: PackageFlags, id) => {
      if (flags.source && id === undefined)
        throw new UsageError('--source requires one package ID');
      if (id !== undefined) checkId(id);
    },
    list: async (env) => (await inventory(env)).items,
    summary: ['id'],
    one: async (env, id, flags) => {
      const item = await readPackage(env, id);
      if (!item) throw new NotFoundError(`package "${id}" does not exist`);
      if (!flags.source) return item.metadata;
      const source = sourceText(item.data);
      if (scrubText(source, env.active.secrets) !== source)
        throw new HaError('Cannot export package source without redacting the active token');
      return source;
    }
  },
  write: {
    order: 12,
    exampleId: 'heating',
    input: { type: 'source', parse: (bytes: Buffer) => packageDocument(bytes).source },
    usesSsh: true,
    help: `${layout} Use a lowercase slug without extension, not secrets. Export first with hactl get package heating --source > item.yaml. Keep a known-good copy.

Supply one UTF-8 mapping up to 1 MiB, with unique keys. Use --file - for stdin. HA !secret and !include tags stay unresolved. The preview diff shows only size and SHA-256 for present live and local files. Comments and line endings count. No generated entities are owned or predicted.

${activation} On warnings or errors, preview and reapply known-good source or remove the new package, then check again. A clean check does not guarantee runtime setup.`,
    deleteHelp: `Removes only packages/<id>.yaml. ${activation}`,
    ...packageWrite
  },
  sync: {
    deferredCheck: 'package_activation',
    inventory: async (env: GetEnv) => {
      const { items, guard } = await inventory(env);
      return items.map(({ id }) => ({
        id,
        verify: async () => !(await livePackage(env, id, guard)).absent
      }));
    },
    folder: 'packages',
    order: 12,
    representation: `Exact UTF-8 source without a generated header. Comments and line endings count. ${layout} ${activation}`,
    lockHash: (live) => live.hash
  }
});
