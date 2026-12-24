import {
  definedNamesHint,
  NoContextError,
  ReadOnlyError,
  TokenMissingError,
  UsageError
} from '../core/errors.ts';
import { configScope } from '../ha/ssh.ts';
import { loadContexts, requireContext, type ContextDefinition } from './contexts.ts';
import { envToken, readAccount } from './credential.ts';
import { configFolder } from './paths.ts';
import { browserSession, fixedLogin, type Login, type SessionEnv } from './session.ts';
import { loadSelection, selectionSource } from './settings.ts';

export interface ActiveContext extends Login {
  readonly context: ContextDefinition;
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

/** Fails before any network or SSH call when the context or its token is missing. */
export async function resolveActiveContext(
  environment: SessionEnv,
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
    return { context: definition, ...fixedLogin(fromEnv, 'env') };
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
  const login =
    stored.type === 'oauth'
      ? browserSession(environment, definition, stored)
      : fixedLogin(stored.token, stored.type);
  // A login that cannot be renewed must fail before the command starts.
  if (transport !== 'ssh') await login.bearer();
  return { context: definition, ...login };
}
