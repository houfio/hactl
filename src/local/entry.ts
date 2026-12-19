import { baseUrl, type ContextDefinition } from './contexts.ts';
import { envToken, readAccount, type Credential, type CredentialEnv } from './credential.ts';
import type { Selection } from './settings.ts';

type StatusEnv = Pick<CredentialEnv, 'env' | 'keychain' | 'scrubToken'>;
export type StoredMethod = Credential['type'] | 'unknown' | 'missing';
type Auth = StoredMethod | 'env';

export async function effectiveAuth(
  deps: StatusEnv,
  name: string,
  known?: StoredMethod
): Promise<Auth> {
  const override = envToken(deps.env, name);
  if (override) {
    deps.scrubToken(override);
    return 'env';
  }
  if (known !== undefined) return known;
  try {
    const account = await readAccount(deps, name);
    return account?.error ? 'unknown' : (account?.credential.type ?? 'missing');
  } catch {
    return 'unknown';
  }
}

export function contextEntry(
  definition: ContextDefinition,
  auth: Auth,
  selection: Selection | undefined
) {
  return {
    ...definition,
    url: baseUrl(definition),
    auth,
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
  return contextEntry(definition, await effectiveAuth(deps, definition.name, known), selection);
}
