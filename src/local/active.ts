import {
  ConflictError,
  definedNamesHint,
  NoContextError,
  ReadOnlyError,
  TokenMissingError,
  UsageError
} from '../core/errors.ts';
import { grant } from '../ha/oauth.ts';
import { configScope } from '../ha/ssh.ts';
import { baseUrl, loadContexts, requireContext, type ContextDefinition } from './contexts.ts';
import {
  checkDestination,
  envToken,
  readAccount,
  saveCredential,
  type Credential,
  type CredentialEnv,
  type Session
} from './credential.ts';
import { withAccount } from './guard.ts';
import { configFolder } from './paths.ts';
import { Secret } from './secret.ts';
import { loadSelection, selectionSource } from './settings.ts';

export interface ActiveContext {
  readonly context: ContextDefinition;
  readonly token: Secret;
  readonly source: 'env' | Credential['type'];
}

export function adminHint(active: ActiveContext): string {
  if (active.source === 'oauth')
    return `Sign in as an administrator with \`hactl context login ${active.context.name}\`.`;
  return active.source === 'env'
    ? 'Set HACTL_TOKEN to a long-lived access token from a Home Assistant administrator.'
    : `Store an admin token with \`hactl context login ${active.context.name} --token\`.`;
}

export function unauthorizedHint(active: ActiveContext): string {
  if (active.source === 'oauth')
    return `Sign in again with \`hactl context login ${active.context.name}\`.`;
  return active.source === 'env'
    ? 'Set HACTL_TOKEN to a new long-lived access token.'
    : `Store a new token with \`hactl context login ${active.context.name} --token\`.`;
}

export type SelectionEnv = CredentialEnv & {
  readonly fetch: typeof fetch;
  readonly now?: () => Temporal.Instant;
};

/** Fails before any network or SSH call when the context or its token is missing. */
export async function resolveActiveContext(
  environment: SelectionEnv,
  intent: 'read' | 'write',
  transport: 'api' | 'ssh' | 'both' = 'api'
): Promise<ActiveContext> {
  const selection = await loadSelection(environment);
  const contexts = await loadContexts(configFolder(environment.env, environment.homedir));
  if (selection === undefined) {
    throw new NoContextError(
      'no context is selected',
      `Select one with \`hactl context use <name>\`. ${definedNamesHint(contexts.map((context) => context.name))}`
    );
  }
  const definition = requireContext(contexts, selection.name, selectionSource(selection));
  if (intent === 'write' && definition.mode !== 'read-write') {
    throw new ReadOnlyError(definition.name);
  }
  if (transport !== 'api') configScope(definition);

  if (
    (environment.env['HACTL_TOKEN'] ?? '') !== '' &&
    (environment.env['HACTL_CONTEXT'] ?? '') === ''
  ) {
    throw new UsageError(
      'HACTL_TOKEN is set without HACTL_CONTEXT',
      'Set HACTL_CONTEXT to the context that should use HACTL_TOKEN, or unset HACTL_TOKEN.'
    );
  }
  const fromEnv = envToken(environment.env, definition.name);
  if (fromEnv !== undefined) {
    environment.scrubToken(fromEnv);
    return { context: definition, token: fromEnv, source: 'env' };
  }
  const account = await readAccount(environment, definition.name);
  if (!account) {
    throw new TokenMissingError(
      `no token is stored for context "${definition.name}"`,
      `Run \`hactl context login ${definition.name}\`, or set HACTL_TOKEN with HACTL_CONTEXT.`
    );
  }
  if (account.error) throw account.error;
  const stored = account.credential;
  const token =
    stored.type === 'oauth'
      ? await sessionToken(environment, definition, stored, transport !== 'ssh')
      : stored.token;
  return { context: definition, token, source: stored.type };
}

/** Renews an expiring login for the same context, even if another one was selected since. */
export async function renewActiveContext(
  environment: SelectionEnv,
  active: ActiveContext
): Promise<ActiveContext> {
  const { context, source } = active;
  if (source !== 'oauth') return active;
  const account = await readAccount(environment, context.name);
  if (account?.credential?.type !== 'oauth') {
    throw new ConflictError(
      `login changed for "${context.name}"`,
      'Check hactl context list and retry.'
    );
  }
  const token = await sessionToken(environment, context, account.credential, true);
  return { ...active, token };
}

async function sessionToken(
  environment: SelectionEnv,
  definition: ContextDefinition,
  stored: Session,
  needsApi: boolean
) {
  checkDestination(stored, definition);
  const fresh = (session: Session) =>
    session.expiresAt - (environment.now?.().epochMilliseconds ?? Date.now()) >= 60_000;
  if (!needsApi || fresh(stored)) return stored.token;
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
    if (fresh(latest)) return new Secret(latest.token.reveal(), [stored.token, latest.token]);
    const renewed = await grant(current, environment.fetch, latest);
    environment.scrubToken(renewed.token);
    const encoded = await saveCredential(environment, definition.name, renewed);
    return new Secret(renewed.token.reveal(), [stored.token, latest.token, renewed.token, encoded]);
  });
}
