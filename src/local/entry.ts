import { envToken } from './active.ts';
import { baseUrl, type ContextDefinition } from './contexts.ts';
import { decodeCredential } from './credential.ts';
import type { Keychain } from './keychain/index.ts';
import { loadSelection, type Selection, type SettingsEnvironment } from './settings.ts';

type TokenState =
  | { token: 'set'; auth: 'token' | 'oauth' }
  | { token: 'env'; auth: 'token' }
  | { token: 'missing' | 'unknown' };

interface ActiveState {
  readonly source: 'env' | 'project' | 'global';
  readonly path?: string;
}

type ContextEntry = ContextDefinition &
  TokenState & {
    readonly active?: ActiveState;
  };

/** Never fails: a missing or broken keychain shows as `unknown`, and HACTL_TOKEN without HACTL_CONTEXT applies to nothing. */
export async function tokenState(
  keychain: Keychain,
  env: Readonly<Record<string, string | undefined>>,
  name: string
): Promise<TokenState> {
  try {
    if (envToken(env, name) !== undefined) {
      return { token: 'env', auth: 'token' };
    }
    const raw = await keychain.get(name);
    return raw ? { token: 'set', auth: decodeCredential(raw).type } : { token: 'missing' };
  } catch {
    return { token: 'unknown' };
  }
}

export function contextEntry(
  definition: ContextDefinition,
  state: { readonly token: TokenState; readonly selection: Selection | undefined }
): ContextEntry {
  const { selection } = state;
  return {
    ...definition,
    url: baseUrl(definition),
    ...state.token,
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
