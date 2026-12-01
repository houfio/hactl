import { baseUrl, type ContextDefinition } from './contexts.ts';
import type { Keychain } from './keychain/index.ts';
import { loadSelection, type Selection, type SettingsEnvironment } from './settings.ts';

export type TokenState = 'set' | 'missing' | 'unknown';

export type ActiveState = false | { readonly source: 'project' | 'global'; readonly path: string };

export interface ContextEntry {
  readonly name: string;
  readonly url: string;
  readonly install: ContextDefinition['install'];
  readonly ssh?: string;
  readonly token: TokenState;
  readonly active: ActiveState;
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
  state: { readonly token: TokenState; readonly selection: Selection | undefined }
): ContextEntry {
  const { selection } = state;
  return {
    name: definition.name,
    url: baseUrl(definition),
    install: definition.install,
    ...(definition.ssh === undefined ? {} : { ssh: definition.ssh }),
    token: state.token,
    active:
      selection?.name === definition.name
        ? { source: selection.source, path: selection.path }
        : false
  };
}

/** The entry of one context, with its current token and active state. */
export async function loadEntry(
  environment: SettingsEnvironment & { readonly keychain: Keychain },
  definition: ContextDefinition
): Promise<ContextEntry> {
  return contextEntry(definition, {
    token: await tokenState(environment.keychain, definition.name),
    selection: await loadSelection(environment)
  });
}
