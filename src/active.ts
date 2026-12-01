import { loadContexts, requireContext, resolveContext, type ResolvedContext } from './contexts.ts';
import { definedNamesHint, NoContextError, TokenMissingError } from './errors.ts';
import type { Keychain } from './keychain/index.ts';
import { configFolder } from './paths.ts';
import type { Secret } from './secret.ts';
import { describeSource, loadSettings, type SettingsEnvironment } from './settings.ts';

export interface ActiveContext {
  readonly context: ResolvedContext;
  readonly token: Secret;
}

type Environment = SettingsEnvironment & { readonly keychain: Keychain };

/** Fails before any network or SSH call when the context or its token is missing. */
export async function resolveActiveContext(
  environment: Environment,
  flags: { readonly context?: string | undefined }
): Promise<ActiveContext> {
  const settings = await loadSettings(environment, { context: flags.context });
  const selected = settings.context;
  if (selected.value === undefined) {
    const contexts = await loadContexts(configFolder(environment.env, environment.homedir));
    throw new NoContextError(
      'no context is selected',
      `Run \`hactl ctx use <name>\` to select one. ${definedNamesHint(contexts.map((context) => context.name))}`
    );
  }
  return resolveNamedContext(environment, selected.value, describeSource('context', selected));
}

/** `source` names where the selection came from, for the `context_not_found` message. */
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
      `Ask the user to run \`hactl ctx token-set ${definition.name}\`; do not try to store a token yourself.`
    );
  }
  return { context: resolveContext(definition), token };
}
