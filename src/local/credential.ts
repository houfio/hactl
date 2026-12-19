import { type } from 'arktype';
import { ConfigError, UnauthorizedError, UsageError } from '../core/errors.ts';
import { baseUrl, type ContextDefinition } from './contexts.ts';
import type { Keychain } from './keychain/index.ts';
import { Secret } from './secret.ts';
import type { SettingsEnvironment } from './settings.ts';

export interface Session {
  readonly type: 'oauth';
  readonly url: string;
  readonly clientId: string;
  readonly token: Secret;
  readonly refresh: Secret;
  readonly expiresAt: number;
}

export type Credential = Session | { readonly type: 'token'; readonly token: Secret };

export type CredentialEnv = SettingsEnvironment & {
  readonly keychain: Keychain;
  readonly scrubToken: (token: Secret) => void;
};

export function envToken(env: SettingsEnvironment['env'], name: string) {
  const token = env['HACTL_TOKEN'];
  return env['HACTL_CONTEXT'] === name && token
    ? new Secret(token.replace(/\r?\n$/, ''))
    : undefined;
}

// Keep the raw snapshot even for corrupt records so login can replace them safely.
export async function readAccount(
  deps: Pick<CredentialEnv, 'keychain' | 'scrubToken'>,
  name: string
) {
  const raw = await deps.keychain.get(name);
  if (!raw) return undefined;
  deps.scrubToken(raw);
  try {
    const credential = decodeCredential(raw);
    if (credential.type === 'oauth') deps.scrubToken(credential.token);
    return { raw, credential };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { raw, error };
  }
}

export async function saveCredential(deps: CredentialEnv, name: string, credential: Credential) {
  const raw = encodeCredential(credential);
  deps.scrubToken(raw);
  await deps.keychain.set(name, raw);
  return raw;
}

const prefix = 'hactl.oauth.';
const version = `${prefix}1.`;
const record = type({
  '+': 'reject',
  url: 'string > 0',
  clientId: 'string > 0',
  token: 'string > 0',
  refresh: 'string > 0',
  expiresAt: 'number.integer'
});

export function manualToken(value: string): Credential {
  if (!/^[A-Za-z0-9._-]+$/.test(value) || value.startsWith(prefix)) {
    throw new UsageError(
      'expected a long-lived Home Assistant token',
      'Paste it at the hidden prompt or pipe it to standard input.'
    );
  }
  return { type: 'token', token: new Secret(value) };
}

export function encodeCredential(credential: Credential): Secret {
  if (credential.type === 'token') return credential.token;
  const { url, clientId, expiresAt, token, refresh } = credential;
  const json = JSON.stringify({
    url,
    clientId,
    expiresAt,
    token: token.reveal(),
    refresh: refresh.reveal()
  });
  return new Secret(version + Buffer.from(json).toString('base64url'));
}

export function decodeCredential(raw: Secret): Credential {
  const value = raw.reveal();
  if (!value.startsWith(prefix)) return { type: 'token', token: raw };
  const invalid = new ConfigError(
    'invalid OAuth record in the keychain',
    'Sign in again with hactl context login <name>.'
  );
  if (!value.startsWith(version)) throw invalid;
  const data = value.slice(version.length);
  const bytes = Buffer.from(data, 'base64url');
  if (bytes.toString('base64url') !== data) throw invalid;
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString());
  } catch {
    throw invalid;
  }
  const result = record(parsed);
  if (result instanceof type.errors) throw invalid;
  const refresh = new Secret(result.refresh);
  return { ...result, type: 'oauth', token: new Secret(result.token, [raw, refresh]), refresh };
}

export function checkDestination(session: Session, context: ContextDefinition) {
  if (session.url !== baseUrl(context))
    throw new UnauthorizedError(
      `login for context "${context.name}" belongs to another URL`,
      `Restore the previous URL to log out, or run \`hactl context login ${context.name}\` for this URL.`
    );
}
