import { type } from 'arktype';
import { ConfigError, UnauthorizedError, UsageError } from '../core/errors.ts';
import { baseUrl, type ContextDefinition } from './contexts.ts';
import { Secret } from './secret.ts';

export interface Session {
  readonly type: 'oauth';
  readonly url: string;
  readonly clientId: string;
  readonly token: Secret;
  readonly refresh: Secret;
  readonly expiresAt: number;
}

export type Credential = Session | { readonly type: 'token'; readonly token: Secret };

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
