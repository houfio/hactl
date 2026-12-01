import { baseUrl, type ContextDefinition } from './contexts.ts';
import type { Keychain } from './keychain/index.ts';
import { loadSettings, type ResolvedSetting, type SettingsEnvironment } from './settings.ts';

export type TokenState = 'set' | 'missing' | 'unknown';

export type ActiveState =
  | false
  | { readonly source: 'flag' | 'env' }
  | { readonly source: 'project' | 'global'; readonly path: string };

export interface ContextEntry {
  readonly name: string;
  readonly url: string;
  readonly install: ContextDefinition['install'];
  readonly ssh?: string;
  readonly token: TokenState;
  readonly active: ActiveState;
}

export function activeState(selected: ResolvedSetting, name: string): ActiveState {
  if (selected.value !== name) {
    return false;
  }
  switch (selected.source) {
    case 'flag':
    case 'env':
      return { source: selected.source };
    case 'project':
    case 'global':
      return { source: selected.source, path: selected.path ?? '' };
    case 'default':
      return false;
    default: {
      const exhaustive: never = selected.source;
      return exhaustive;
    }
  }
}

/** Never fails: a missing or broken keychain shows as `unknown`. */
export async function tokenState(keychain: Keychain, name: string): Promise<TokenState> {
  try {
    return (await keychain.has(name)) ? 'set' : 'missing';
  } catch {
    return 'unknown';
  }
}

export function contextEntry(
  definition: ContextDefinition,
  state: { readonly token: TokenState; readonly active: ActiveState }
): ContextEntry {
  return {
    name: definition.name,
    url: baseUrl(definition),
    install: definition.install,
    ...(definition.ssh === undefined ? {} : { ssh: definition.ssh }),
    token: state.token,
    active: state.active
  };
}

/** The entry of one context, as selected without any `--context` flag. */
export async function loadEntry(
  environment: SettingsEnvironment & { readonly keychain: Keychain },
  definition: ContextDefinition
): Promise<ContextEntry> {
  const selected = (await loadSettings(environment, {})).context;
  return contextEntry(definition, {
    token: await tokenState(environment.keychain, definition.name),
    active: activeState(selected, definition.name)
  });
}
