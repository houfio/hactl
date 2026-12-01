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

/**
 * The context and token a command that talks to HA uses. Fails before any network or SSH call
 * when nothing is selected, the selection is undefined, or the token is missing.
 */
export async function resolveActiveContext(
  environment: SettingsEnvironment & { readonly keychain: Keychain },
  flags: { readonly context?: string | undefined }
): Promise<ActiveContext> {
  const settings = await loadSettings(environment, { context: flags.context });
  const contexts = await loadContexts(configFolder(environment.env, environment.homedir));
  const selected = settings.context;
  if (selected.value === undefined) {
    throw new NoContextError(
      'no context is selected',
      `Run \`hactl ctx use <name>\` to select one. ${definedNamesHint(contexts.map((context) => context.name))}`
    );
  }
  const definition = requireContext(contexts, selected.value, describeSource('context', selected));
  const token = await environment.keychain.get(definition.name);
  if (token === undefined) {
    throw new TokenMissingError(
      `no token is stored for context "${definition.name}"`,
      `Ask the user to run \`hactl ctx token-set ${definition.name}\`; do not try to store a token yourself.`
    );
  }
  return { context: resolveContext(definition), token };
}
