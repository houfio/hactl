import { type } from 'arktype';
import { ConfigError, ContextNotFoundError, definedNamesHint, UsageError } from './errors.ts';
import { readJsonFile, writeJsonFile } from './json-file.ts';
import { contextsPath } from './paths.ts';

export const contextNamePattern = /^[a-z0-9][a-z0-9-]*$/;

const nonEmpty = type('string > 0');

/** Whether the URL's authority names a user, with or without a scheme. */
export function hasCredentials(url: string): boolean {
  const authority = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0] ?? '';
  return authority.includes('@');
}

const httpUrl = type('string.url.http');
// Rejected before the URL is validated, whose message would repeat it.
const url = type('string').narrow((value, context) => {
  if (hasCredentials(value)) {
    return context.reject({ expected: 'a URL without a user name or password', actual: '' });
  }
  return httpUrl.allows(value) || context.reject({ expected: 'an http or https URL' });
});

const install = type({ '+': 'reject', type: "'haos'" }).or({
  '+': 'reject',
  type: "'docker'",
  container: nonEmpty
});

/** A context as stored in `contexts.json`; there are no defaults, so this is also what commands use. */
export const contextDefinition = type({
  '+': 'reject',
  name: contextNamePattern,
  url,
  install,
  'ssh?': nonEmpty
});
export type ContextDefinition = typeof contextDefinition.infer;

const contextsFile = type({ '+': 'reject', contexts: contextDefinition.array() });

/** The context URL without trailing slashes, so paths can be appended and output stays stable. */
export function baseUrl(definition: ContextDefinition): string {
  return definition.url.replace(/\/+$/, '');
}

export async function loadContexts(folder: string): Promise<readonly ContextDefinition[]> {
  const path = contextsPath(folder);
  const file = await readJsonFile(path, contextsFile);
  if (file === undefined) {
    return [];
  }
  const seen = new Set<string>();
  for (const definition of file.contexts) {
    if (seen.has(definition.name)) {
      throw new ConfigError(`${path}: context name "${definition.name}" is defined more than once`);
    }
    seen.add(definition.name);
  }
  return file.contexts;
}

export async function saveContexts(
  folder: string,
  contexts: readonly ContextDefinition[]
): Promise<void> {
  await writeJsonFile(contextsPath(folder), { contexts });
}

export function findContext(
  contexts: readonly ContextDefinition[],
  contextName: string
): ContextDefinition | undefined {
  return contexts.find((definition) => definition.name === contextName);
}

export function requireContext(
  contexts: readonly ContextDefinition[],
  contextName: string,
  source?: string
): ContextDefinition {
  const definition = findContext(contexts, contextName);
  if (definition === undefined) {
    const from = source === undefined ? '' : ` (selected by ${source})`;
    throw new ContextNotFoundError(
      `context "${contextName}" is not defined${from}`,
      definedNamesHint(contexts.map((context) => context.name))
    );
  }
  return definition;
}

export function parseContextName(input: string): string {
  if (!contextNamePattern.test(input)) {
    throw new UsageError(
      `invalid context name "${input}"`,
      'Use lowercase letters, digits and dashes.'
    );
  }
  return input;
}
