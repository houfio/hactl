import { type } from 'arktype';
import { UsageError } from '../core/errors.ts';
import {
  contextDefinition,
  findContext,
  loadContexts,
  requireContext,
  saveContexts,
  type ContextDefinition
} from '../local/contexts.ts';
import { readAccount, type CredentialEnv } from '../local/credential.ts';
import { loadEntry, type StoredMethod } from '../local/entry.ts';
import { withAccount, withConfiguration } from '../local/guard.ts';
import { NoKeychainError } from '../local/keychain/index.ts';
import { configFolder } from '../local/paths.ts';
import {
  clearGlobalContext,
  hasGlobalSettings,
  loadSelection,
  selectionSource,
  setGlobalContext,
  setProjectContext
} from '../local/settings.ts';

export interface SetFlags {
  readonly url?: string;
  readonly mode?: ContextDefinition['mode'];
  readonly install?: 'haos' | 'docker';
  readonly container?: string;
  readonly ssh?: string;
  readonly noSsh?: boolean;
}

function buildSsh(flags: SetFlags, existing: ContextDefinition['ssh']): ContextDefinition['ssh'] {
  if (flags.noSsh) {
    if (flags.ssh !== undefined || flags.install !== undefined || flags.container !== undefined) {
      throw new UsageError('--no-ssh cannot be combined with --ssh, --install or --container');
    }
    return undefined;
  }
  const target = flags.ssh ?? existing?.target;
  const install = flags.install ?? existing?.install;
  if (target === undefined) {
    if (install !== undefined || flags.container !== undefined) {
      throw new UsageError('--install and --container require an SSH target (--ssh)');
    }
    return undefined;
  }
  if (install === undefined) throw new UsageError('adding --ssh requires --install haos or docker');
  if (install === 'haos') {
    if (flags.container !== undefined) {
      throw new UsageError('--container only applies to docker contexts');
    }
    return { target, install };
  }
  const container =
    flags.container ?? (existing?.install === 'docker' ? existing.container : undefined);
  if (container === undefined) {
    throw new UsageError('docker contexts require --container');
  }
  return { target, install, container };
}

export async function setContext(deps: CredentialEnv, flags: SetFlags, name: string) {
  const folder = configFolder(deps.env, deps.homedir);
  const { definition, selection } = await withAccount(deps.homedir, name, () =>
    withConfiguration(folder, () => saveProfile(deps, folder, flags, name))
  );
  return loadEntry(deps, definition, selection);
}

async function saveProfile(deps: CredentialEnv, folder: string, flags: SetFlags, name: string) {
  const contexts = await loadContexts(folder);
  const existing = findContext(contexts, name);

  if (!existing && (flags.url === undefined || flags.mode === undefined)) {
    throw new UsageError(`creating context "${name}" requires --url and --mode`);
  }

  const ssh = buildSsh(flags, existing?.ssh);
  const definition = contextDefinition({
    name,
    url: flags.url ?? existing?.url,
    mode: flags.mode ?? existing?.mode,
    ...(ssh === undefined ? {} : { ssh })
  });
  if (definition instanceof type.errors) {
    throw new UsageError(`invalid context "${name}": ${definition.summary}`);
  }

  // An empty global file records a previously cleared selection.
  const first = contexts.length === 0 && !(await hasGlobalSettings(folder));
  const selection = await loadSelection(deps, first ? { name, source: 'global' } : undefined);
  await saveContexts(
    folder,
    existing === undefined
      ? [...contexts, definition]
      : contexts.map((context) => (context.name === name ? definition : context))
  );

  if (first) await setGlobalContext(folder, name);
  return { definition, selection };
}

type DeleteEnv = CredentialEnv & { process: { stderr: { write: (message: string) => void } } };
export async function deleteContext(deps: DeleteEnv, name: string) {
  const folder = configFolder(deps.env, deps.homedir);
  return withAccount(deps.homedir, name, () =>
    withConfiguration(folder, () => removeProfile(deps, folder, name))
  );
}

async function removeProfile(deps: DeleteEnv, folder: string, name: string) {
  const contexts = await loadContexts(folder);
  const definition = requireContext(contexts, name);
  const selection = await loadSelection(deps);
  let method: StoredMethod = 'unknown';
  try {
    const account = await readAccount(deps, name);
    method = account?.error ? 'unknown' : (account?.credential.type ?? 'missing');
    await deps.keychain.delete(name);
    if (method === 'oauth' || method === 'unknown')
      deps.process.stderr.write(
        'hint: Local deletion did not revoke the browser session. Revoke it in your Home Assistant profile.\n'
      );
  } catch (exc) {
    if (!(exc instanceof NoKeychainError)) {
      throw exc;
    }
  }
  await saveContexts(
    folder,
    contexts.filter((profile) => profile.name !== name)
  );
  await clearGlobalContext(folder, name);
  return loadEntry(deps, definition, selection, method);
}

export async function listContexts(deps: CredentialEnv) {
  const contexts = await loadContexts(configFolder(deps.env, deps.homedir));
  const selection = await loadSelection(deps);
  if (selection !== undefined) {
    requireContext(contexts, selection.name, selectionSource(selection));
  }
  return Promise.all(contexts.map((definition) => loadEntry(deps, definition, selection)));
}

export async function selectContext(
  deps: CredentialEnv,
  flags: { readonly project?: boolean },
  name: string
) {
  const folder = configFolder(deps.env, deps.homedir);
  const selected = await withConfiguration(folder, async () => {
    const definition = requireContext(await loadContexts(folder), name);
    if (flags.project) return { definition, selection: await setProjectContext(deps, name) };
    const selection = await loadSelection(deps, { name, source: 'global' });
    await setGlobalContext(folder, name);
    return { definition, selection };
  });
  return {
    selection: selected.selection,
    entry: await loadEntry(deps, selected.definition, selected.selection)
  };
}
