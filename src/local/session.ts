import { ConflictError } from '../core/errors.ts';
import { grant } from '../ha/oauth.ts';
import { baseUrl, loadContexts, requireContext, type ContextDefinition } from './contexts.ts';
import {
  checkDestination,
  readAccount,
  saveCredential,
  type Credential,
  type CredentialEnv,
  type Session
} from './credential.ts';
import { withAccount } from './guard.ts';
import { configFolder } from './paths.ts';
import { Secret, type Redactor } from './secret.ts';

export type SessionEnv = CredentialEnv & {
  readonly fetch: typeof fetch;
  readonly now?: () => Temporal.Instant;
};

/** How a command authenticates for as long as it runs. */
export interface Login {
  readonly source: 'env' | Credential['type'];
  /** The token for one request or connection. Ask again for the next: it can be renewed. */
  readonly bearer: () => Promise<Secret>;
  /** Covers every token this login has used, without giving any out. */
  readonly secrets: Redactor;
}

export const fixedLogin = (token: Secret, source: Login['source']): Login => ({
  source,
  bearer: async () => token,
  secrets: token
});

/** A browser login that renews itself when a request finds it about to expire. */
export function browserSession(
  environment: SessionEnv,
  definition: ContextDefinition,
  stored: Session
): Login {
  checkDestination(stored, definition);
  let session = stored;
  let renewal: Promise<void> | undefined;
  const renew = async () => {
    try {
      session = await renewSession(environment, definition, session);
    } finally {
      renewal = undefined;
    }
  };
  return {
    source: 'oauth',
    async bearer() {
      if (!isFresh(environment, session)) await (renewal ??= renew());
      return session.token;
    },
    secrets: { scrub: (value, replace) => session.token.scrub(value, replace) }
  };
}

const isFresh = (environment: SessionEnv, session: Session) =>
  session.expiresAt - (environment.now?.().epochMilliseconds ?? Date.now()) >= 60_000;

/** Adopts another process's renewal or requests one, unless the profile or login changed. */
function renewSession(
  environment: SessionEnv,
  definition: ContextDefinition,
  stored: Session
): Promise<Session> {
  return withAccount(environment.homedir, definition.name, async () => {
    const current = requireContext(
      await loadContexts(configFolder(environment.env, environment.homedir)),
      definition.name
    );
    if (current.mode !== definition.mode || baseUrl(current) !== baseUrl(definition)) {
      throw new ConflictError(
        `context "${definition.name}" changed before refresh`,
        'Check hactl context list and retry.'
      );
    }
    const latest = (await readAccount(environment, definition.name))?.credential;
    if (
      latest?.type !== 'oauth' ||
      latest.clientId !== stored.clientId ||
      latest.refresh.reveal() !== stored.refresh.reveal()
    ) {
      throw new ConflictError(
        `login changed for "${definition.name}"`,
        'Check hactl context list and retry.'
      );
    }
    checkDestination(latest, current);
    if (isFresh(environment, latest)) return replacing(latest, [stored.token]);
    const renewed = await grant(current, environment.fetch, latest);
    environment.scrubToken(renewed.token);
    const encoded = await saveCredential(environment, definition.name, renewed);
    return replacing(renewed, [stored.token, latest.token, encoded]);
  });
}

/** The session with a token whose redaction also covers the secrets it replaces. */
const replacing = (session: Session, replaced: readonly Secret[]): Session => ({
  ...session,
  token: new Secret(session.token.reveal(), [session.token, ...replaced])
});
