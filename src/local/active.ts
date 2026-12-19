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
import { checkDestination, decodeCredential, encodeCredential } from './credential.ts';
import { withAccount } from './keychain/guard.ts';
import type { Keychain } from './keychain/index.ts';
import { configFolder } from './paths.ts';
import { Secret } from './secret.ts';
import { loadSelection, selectionSource, type SettingsEnvironment } from './settings.ts';

export interface ActiveContext {
  readonly context: ContextDefinition;
  readonly token: Secret;
  readonly source: 'env' | 'keychain' | 'oauth';
}

/** The token HACTL_TOKEN provides, but only for the context HACTL_CONTEXT names; one trailing newline is removed. */
export function envToken(
  env: Readonly<Record<string, string | undefined>>,
  name: string
): Secret | undefined {
  const token = env['HACTL_TOKEN'];
  return env['HACTL_CONTEXT'] === name && token !== undefined && token !== ''
    ? new Secret(token.replace(/\r?\n$/, ''))
    : undefined;
}

/** Points to where an admin-level long-lived access token comes from. */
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

export type SelectionEnv = SettingsEnvironment & {
  readonly fetch?: typeof fetch;
  readonly now?: () => Temporal.Instant;
  readonly keychain: Keychain;
  readonly scrubToken: (token: Secret) => void;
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
  const resolved = (token: Secret, source: ActiveContext['source']): ActiveContext => {
    environment.scrubToken(token);
    return { context: definition, token, source };
  };
  const fromEnv = envToken(environment.env, definition.name);
  if (fromEnv !== undefined) {
    return resolved(fromEnv, 'env');
  }
  const token = await environment.keychain.get(definition.name);
  if (token === undefined) {
    throw new TokenMissingError(
      `no token is stored for context "${definition.name}"`,
      `Run \`hactl context login ${definition.name}\`, or set HACTL_TOKEN with HACTL_CONTEXT.`
    );
  }
  const stored = decodeCredential(token);
  if (stored.type === 'token') return resolved(stored.token, 'keychain');
  checkDestination(stored, definition);
  const now = () => environment.now?.().epochMilliseconds ?? Date.now();
  if (transport === 'ssh' || stored.expiresAt - now() >= 60_000)
    return resolved(stored.token, 'oauth');
  environment.scrubToken(stored.token);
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
    const raw = await environment.keychain.get(definition.name);
    const latest = raw && decodeCredential(raw);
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
    if (latest.expiresAt - now() >= 60_000)
      return resolved(new Secret(latest.token.reveal(), [stored.token, latest.token]), 'oauth');
    const renewed = await grant(current, environment.fetch ?? fetch, latest);
    const encoded = encodeCredential(renewed);
    const bearer = new Secret(renewed.token.reveal(), [
      stored.token,
      latest.token,
      renewed.token,
      encoded
    ]);
    environment.scrubToken(bearer);
    await environment.keychain.set(definition.name, encoded);
    return resolved(bearer, 'oauth');
  });
}
