import { type } from 'arktype';
import { ConfigError, ContextNotFoundError, definedNamesHint, UsageError } from '../core/errors.ts';
import { readJsonFile, writeJsonFile } from './json-file.ts';
import { contextsPath } from './paths.ts';

const contextNamePattern = /^[a-z0-9][a-z0-9-]*$/;
export const contextModes = ['read-only', 'read-write'] as const;

const nonEmpty = type('string > 0');

/** Whether the URL's authority names a user, with or without a scheme. */
function hasCredentials(url: string): boolean {
  const authority = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0] ?? '';
  return authority.includes('@');
}

const httpUrl = type('string.url.http');
// Rejected before the URL is validated, whose message would repeat it.
const url = type('string').narrow((value, context) => {
  if (hasCredentials(value)) {
    return context.reject({ expected: 'a URL without a user name or password', actual: '' });
  }
  if (!httpUrl.allows(value)) {
    return context.reject({ expected: 'an http or https URL' });
  }
  const parsed = new URL(value);
  if (parsed.username !== '' || parsed.password !== '') {
    return context.reject({ expected: 'a URL without a user name or password', actual: '' });
  }
  return (
    !/[?#]/.test(parsed.href) ||
    context.reject({
      expected: 'a base URL without a query or fragment',
      actual: ''
    })
  );
});

const ssh = type({ '+': 'reject', target: nonEmpty, install: "'haos'" }).or({
  '+': 'reject',
  target: nonEmpty,
  install: "'docker'",
  container: nonEmpty
});

/** A context as stored in `contexts.json`; there are no defaults, so this is also what commands use. */
export const contextDefinition = type({
  '+': 'reject',
  name: contextNamePattern,
  mode: type.enumerated(...contextModes),
  url,
  'ssh?': ssh
});
export type ContextDefinition = typeof contextDefinition.infer;

const contextsFile = type({ '+': 'reject', contexts: contextDefinition.array() });

export function baseUrl(definition: ContextDefinition): string {
  return new URL(definition.url).href.replace(/\/+$/, '');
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
      'Start with a lowercase letter or digit. Use only lowercase letters, digits and dashes.'
    );
  }
  return input;
}
