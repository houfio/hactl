import { type } from 'arktype';
import { ConfigError, ContextNotFoundError, definedNamesHint, UsageError } from './errors.ts';
import { readJsonFile, writeJsonFile } from './json-file.ts';
import { contextsPath } from './paths.ts';

export const contextNamePattern = /^[a-z0-9][a-z0-9-]*$/;

const name = type(contextNamePattern);
const nonEmpty = type('string > 0');

const haosContext = type({
  '+': 'reject',
  name,
  url: 'string.url',
  install: "'haos'",
  'ssh?': nonEmpty,
  'configDir?': nonEmpty
});

const dockerContext = type({
  '+': 'reject',
  name,
  url: 'string.url',
  install: "'docker'",
  ssh: nonEmpty,
  'configDir?': nonEmpty,
  'container?': nonEmpty
});

/** A context as stored in `contexts.json`: only the fields the user set. */
export const contextDefinition = haosContext.or(dockerContext);
export type ContextDefinition = typeof contextDefinition.infer;

const contextsFile = type({ '+': 'reject', contexts: contextDefinition.array() });

export type ResolvedContext =
  | {
      readonly name: string;
      readonly url: string;
      readonly install: 'haos';
      readonly ssh: string;
      readonly configDir: string;
    }
  | {
      readonly name: string;
      readonly url: string;
      readonly install: 'docker';
      readonly ssh: string;
      readonly configDir: string;
      readonly container: string;
    };

/** Applies the defaults that are not stored in the file. */
export function resolveContext(definition: ContextDefinition): ResolvedContext {
  switch (definition.install) {
    case 'haos':
      return {
        name: definition.name,
        url: definition.url,
        install: 'haos',
        ssh: definition.ssh ?? `root@${new URL(definition.url).hostname}`,
        configDir: definition.configDir ?? '/config'
      };
    case 'docker':
      return {
        name: definition.name,
        url: definition.url,
        install: 'docker',
        ssh: definition.ssh,
        configDir: definition.configDir ?? '/opt/homeassistant/config',
        container: definition.container ?? 'homeassistant'
      };
    default: {
      const exhaustive: never = definition;
      return exhaustive;
    }
  }
}

/** Reads `contexts.json`; a missing file means no contexts. */
export async function loadContexts(folder: string): Promise<readonly ContextDefinition[]> {
  const path = contextsPath(folder);
  const file = await readJsonFile(path, contextsFile);
  if (file === undefined) {
    return [];
  }
  const seen = new Set<string>();
  for (const definition of file.contexts) {
    if (seen.has(definition.name)) {
      throw new ConfigError(
        `${path}: context name "${definition.name}" is defined more than once`,
        'Fix or remove the file; hactl does not rewrite a file it cannot read.'
      );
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

/** Stricli parser for a context name argument. */
export function parseContextName(input: string): string {
  if (!contextNamePattern.test(input)) {
    throw new UsageError(
      `invalid context name "${input}"`,
      `Use lowercase letters, digits and dashes, starting with a letter or digit (${contextNamePattern.source}).`
    );
  }
  return input;
}
