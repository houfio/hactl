import { baseUrl, type ContextDefinition } from './contexts.ts';
import { envToken, readAccount, type Credential, type CredentialEnv } from './credential.ts';
import type { Selection } from './settings.ts';

type TokenState =
  | { token: 'set'; auth: Credential['type'] }
  | { token: 'env'; auth: 'token' }
  | { token: 'missing' | 'unknown' };

type ContextEntry = ContextDefinition &
  TokenState & {
    readonly active?: Omit<Selection, 'name'>;
  };

type StatusEnv = Pick<CredentialEnv, 'env' | 'keychain' | 'scrubToken'>;
type StoredMethod = Credential['type'] | 'unknown' | 'missing';

export async function tokenState(
  deps: StatusEnv,
  name: string,
  known?: StoredMethod
): Promise<TokenState> {
  const override = envToken(deps.env, name);
  if (override) {
    deps.scrubToken(override);
    return { token: 'env', auth: 'token' };
  }
  let method = known;
  if (!method) {
    try {
      const account = await readAccount(deps, name);
      method = account?.error ? 'unknown' : (account?.credential.type ?? 'missing');
    } catch {
      return { token: 'unknown' };
    }
  }
  return method === 'unknown' || method === 'missing'
    ? { token: method }
    : { token: 'set', auth: method };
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

export async function loadEntry(
  deps: CredentialEnv,
  definition: ContextDefinition,
  selection: Selection | undefined,
  known?: StoredMethod
) {
  const token = await tokenState(deps, definition.name, known);
  return contextEntry(definition, { selection, token });
}
