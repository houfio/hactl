import { envToken } from './active.ts';
import { baseUrl, type ContextDefinition } from './contexts.ts';
import type { Keychain } from './keychain/index.ts';
import { loadSelection, type Selection, type SettingsEnvironment } from './settings.ts';

type TokenState = 'set' | 'missing' | 'unknown' | 'env';

interface ActiveState {
  readonly source: 'env' | 'project' | 'global';
  readonly path?: string;
}

interface ContextEntry {
  readonly name: string;
  readonly url: string;
  readonly install: ContextDefinition['install'];
  readonly ssh?: string;
  readonly components?: readonly string[];
  readonly token: TokenState;
  readonly active?: ActiveState;
}

/** Never fails: a missing or broken keychain shows as `unknown`, and HACTL_TOKEN without HACTL_CONTEXT applies to nothing. */
export async function tokenState(
  keychain: Keychain,
  env: Readonly<Record<string, string | undefined>>,
  name: string
): Promise<TokenState> {
  try {
    if (envToken(env, name) !== undefined) {
      return 'env';
    }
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
    ...(definition.components === undefined ? {} : { components: definition.components }),
    token: state.token,
    ...(selection?.name === definition.name
      ? {
          active: {
            source: selection.source,
            ...(selection.path === undefined ? {} : { path: selection.path })
          }
        }
      : {})
  };
}

/** The entry of one context, with its current token and active state. */
export async function loadEntry(
  environment: SettingsEnvironment & { readonly keychain: Keychain },
  definition: ContextDefinition
): Promise<ContextEntry> {
  return contextEntry(definition, {
    token: await tokenState(environment.keychain, environment.env, definition.name),
    selection: await loadSelection(environment)
  });
}
