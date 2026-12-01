import { loadContexts, requireContext, type ContextDefinition } from './contexts.ts';
import { definedNamesHint, NoContextError, TokenMissingError } from './errors.ts';
import type { Keychain } from './keychain/index.ts';
import { configFolder } from './paths.ts';
import type { Secret } from './secret.ts';
import { loadSelection, type SettingsEnvironment } from './settings.ts';

export interface ActiveContext {
  readonly context: ContextDefinition;
  readonly token: Secret;
}

type Environment = SettingsEnvironment & { readonly keychain: Keychain };

/** Fails before any network or SSH call when the context or its token is missing. */
export async function resolveActiveContext(environment: Environment): Promise<ActiveContext> {
  const selection = await loadSelection(environment);
  if (selection === undefined) {
    const contexts = await loadContexts(configFolder(environment.env, environment.homedir));
    throw new NoContextError(
      'no context is selected',
      `Select one with \`hactl ctx use <name>\`. ${definedNamesHint(contexts.map((context) => context.name))}`
    );
  }
  return resolveNamedContext(environment, selection.name, selection.path);
}

/** `source` is the file that selected `name`, for the `context_not_found` message. */
export async function resolveNamedContext(
  environment: Environment,
  name: string,
  source?: string
): Promise<ActiveContext> {
  const contexts = await loadContexts(configFolder(environment.env, environment.homedir));
  const definition = requireContext(contexts, name, source);
  const token = await environment.keychain.get(definition.name);
  if (token === undefined) {
    throw new TokenMissingError(
      `no token is stored for context "${definition.name}"`,
      `Run \`hactl ctx token-set ${definition.name}\`.`
    );
  }
  return { context: definition, token };
}
