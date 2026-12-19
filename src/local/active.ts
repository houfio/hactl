import {
  definedNamesHint,
  NoContextError,
  ReadOnlyError,
  TokenMissingError,
  UsageError
} from '../core/errors.ts';
import { loadContexts, requireContext, type ContextDefinition } from './contexts.ts';
import type { Keychain } from './keychain/index.ts';
import { configFolder } from './paths.ts';
import { Secret } from './secret.ts';
import { loadSelection, selectionSource, type SettingsEnvironment } from './settings.ts';

export interface ActiveContext {
  readonly context: ContextDefinition;
  readonly token: Secret;
  readonly source: 'env' | 'keychain';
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
  return active.source === 'env'
    ? 'Set HACTL_TOKEN to a long-lived access token from a Home Assistant administrator.'
    : `Store an admin token with \`hactl context token-set ${active.context.name}\`.`;
}

/** A rejected stored token is replaced with token-set; a rejected HACTL_TOKEN only in the environment. */
export function unauthorizedHint(active: ActiveContext): string {
  return active.source === 'env'
    ? 'Set HACTL_TOKEN to a new long-lived access token.'
    : `Store a new token with \`hactl context token-set ${active.context.name}\`.`;
}

export type SelectionEnv = SettingsEnvironment & {
  readonly keychain: Keychain;
  readonly scrubToken: (token: Secret) => void;
};

/** Fails before any network or SSH call when the context or its token is missing. */
export async function resolveActiveContext(
  environment: SelectionEnv,
  intent: 'read' | 'write'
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
      `Store one with \`hactl context token-set ${definition.name}\`, or set HACTL_TOKEN with HACTL_CONTEXT.`
    );
  }
  return resolved(token, 'keychain');
}
