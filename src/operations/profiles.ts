import { type } from 'arktype';
import { UsageError } from '../core/errors.ts';
import type { SelectionEnv } from '../local/active.ts';
import {
  contextDefinition,
  findContext,
  loadContexts,
  requireContext,
  saveContexts,
  type ContextDefinition
} from '../local/contexts.ts';
import { contextEntry, loadEntry, tokenState } from '../local/entry.ts';
import { NoKeychainError } from '../local/keychain/index.ts';
import { configFolder } from '../local/paths.ts';
import { Secret } from '../local/secret.ts';
import {
  clearGlobalContext,
  hasGlobalSettings,
  loadSelection,
  selectionSource,
  setGlobalContext,
  setProjectContext
} from '../local/settings.ts';

type ProfileEnv = Omit<SelectionEnv, 'scrubToken'>;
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

export async function setContext(deps: ProfileEnv, flags: SetFlags, name: string) {
  const folder = configFolder(deps.env, deps.homedir);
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
  const entry = contextEntry(definition, {
    selection,
    token: await tokenState(deps.keychain, deps.env, name)
  });
  return entry;
}

export async function storeToken(
  deps: ProfileEnv & { readToken: () => Promise<string> },
  name: string
) {
  const definition = requireContext(await loadContexts(configFolder(deps.env, deps.homedir)), name);

  const token = (await deps.readToken()).replace(/\r?\n$/, '');
  if (token === '') {
    throw new UsageError(
      'no token was given',
      'Paste it at the prompt or pipe it to standard input.'
    );
  }
  const selection = await loadSelection(deps);
  await deps.keychain.set(name, new Secret(token));
  return contextEntry(definition, {
    selection,
    token: await tokenState(deps.keychain, deps.env, name)
  });
}

export async function deleteContext(deps: ProfileEnv, name: string) {
  const folder = configFolder(deps.env, deps.homedir);
  const contexts = await loadContexts(folder);
  const entry = await loadEntry(deps, requireContext(contexts, name));

  try {
    await deps.keychain.delete(name);
  } catch (exc) {
    // Without a keychain, hactl cannot have stored a token for deps context.
    if (!(exc instanceof NoKeychainError)) {
      throw exc;
    }
  }
  await saveContexts(
    folder,
    contexts.filter((definition) => definition.name !== name)
  );
  await clearGlobalContext(folder, name);
  return entry;
}

export async function listContexts(deps: ProfileEnv) {
  const contexts = await loadContexts(configFolder(deps.env, deps.homedir));
  const selection = await loadSelection(deps);
  if (selection !== undefined) {
    requireContext(contexts, selection.name, selectionSource(selection));
  }
  const entries = await Promise.all(
    contexts.map(async (definition) =>
      contextEntry(definition, {
        token: await tokenState(deps.keychain, deps.env, definition.name),
        selection
      })
    )
  );
  return entries;
}

export async function selectContext(
  deps: ProfileEnv,
  flags: { readonly project?: boolean },
  name: string
) {
  const folder = configFolder(deps.env, deps.homedir);
  const definition = requireContext(await loadContexts(folder), name);
  let selection;
  if (flags.project === true) {
    selection = await setProjectContext(deps, name);
  } else {
    selection = await loadSelection(deps, { name, source: 'global' });
    await setGlobalContext(folder, name);
  }
  return {
    selection,
    entry: contextEntry(definition, {
      token: await tokenState(deps.keychain, deps.env, name),
      selection
    })
  };
}
