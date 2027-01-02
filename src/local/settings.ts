import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type } from 'arktype';
import { ConfigError, ConflictError } from '../core/errors.ts';
import { errorMessage } from '../core/util.ts';
import { withProject } from './guard.ts';
import { isNotFound, readJsonFile, writeJsonFile, type Schema } from './json-file.ts';
import { configFolder, globalSettingsPath } from './paths.ts';

/** Any folder may set these, so nothing here may affect where a token goes, how a host is reached, or what runs. */
const globalSchema = type({ '+': 'reject', 'context?': 'string > 0' });
const projectSchema = type({ '+': 'reject', 'context?': 'string > 0', 'workspace?': 'string' });

const projectFileName = '.hactl.json';

/** The selected context and what selects it; `path` is absent when HACTL_CONTEXT does. */
export interface Selection {
  readonly name: string;
  readonly source: 'env' | 'project' | 'global';
  readonly path?: string;
}

export async function findProjectFile(cwd: string): Promise<string | undefined> {
  for (let folder = cwd; ; folder = dirname(folder)) {
    const path = join(folder, projectFileName);
    try {
      // eslint-disable-next-line no-await-in-loop -- Stop at the nearest file without probing ancestors.
      if ((await stat(path)).isFile()) {
        return path;
      }
    } catch (exc) {
      if (!isNotFound(exc)) {
        throw settingsIoError(path, exc);
      }
    }
    if (dirname(folder) === folder) {
      return undefined;
    }
  }
}

function settingsIoError(path: string, exc: unknown): ConfigError {
  return new ConfigError(`${path}: ${errorMessage(exc)}`);
}

async function loadSettingsFile<T>(path: string, schema: Schema<T>): Promise<T | undefined> {
  try {
    return await readJsonFile(path, schema);
  } catch (exc) {
    throw exc instanceof ConfigError ? exc : settingsIoError(path, exc);
  }
}

export async function readProject(path: string) {
  const project = await loadSettingsFile(path, projectSchema);
  const value = project?.workspace;
  if (
    value !== undefined &&
    (!value.trim() ||
      /^[~/]/.test(value) ||
      /[\\:\0]/.test(value) ||
      value.split('/').includes('..'))
  ) {
    throw new ConfigError(
      `${path}: workspace must be "." or a relative directory inside the project; use / between directories`
    );
  }
  return project;
}

export interface SettingsEnvironment {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly homedir: string;
}

/** What selected the context, for messages: the file's path, or the variable. */
export function selectionSource(selection: Selection): string {
  return selection.source === 'env' ? 'HACTL_CONTEXT' : (selection.path ?? '');
}

export async function loadSelection(
  environment: SettingsEnvironment,
  planned?: Selection
): Promise<Selection | undefined> {
  const fromEnv = environment.env['HACTL_CONTEXT'];
  if (fromEnv !== undefined && fromEnv !== '') {
    return { name: fromEnv, source: 'env' };
  }
  const projectPath =
    planned?.source === 'project' ? planned.path : await findProjectFile(environment.cwd);
  const globalPath = globalSettingsPath(configFolder(environment.env, environment.homedir));
  const load = async (source: 'project' | 'global', path: string | undefined) => {
    if (path === undefined) {
      return undefined;
    }
    if (planned?.source === source) return { name: planned.name, source, path };
    const settings =
      source === 'project' ? await readProject(path) : await loadSettingsFile(path, globalSchema);
    const name = settings?.context;
    return name === undefined ? undefined : { name, source, path };
  };
  const [project, global] = await Promise.all([
    load('project', projectPath),
    load('global', globalPath)
  ]);
  return project ?? global;
}

export async function hasGlobalSettings(folder: string): Promise<boolean> {
  return (await loadSettingsFile(globalSettingsPath(folder), globalSchema)) !== undefined;
}

/** `undefined` removes the global selection. */
export async function setGlobalContext(folder: string, name: string | undefined): Promise<void> {
  await writeJsonFile(globalSettingsPath(folder), name === undefined ? {} : { context: name });
}

/** Selects `name` for `cwd` and everything below it. */
export async function setProjectContext(
  environment: SettingsEnvironment,
  name: string
): Promise<Selection | undefined> {
  const path = join(environment.cwd, projectFileName);
  return withProject(path, async () => {
    const project = await readProject(path);
    const selection = await loadSelection(environment, { name, source: 'project', path });
    // Not secret, and often committed, so it gets the same mode as any other project file.
    await writeJsonFile(path, { ...project, context: name }, 0o666);
    return selection;
  });
}

/** Names the context in the project file that applies to `cwd`, or in a new one in `folder`. */
export async function nameProjectContext(cwd: string, folder: string, name: string) {
  const path = (await findProjectFile(cwd)) ?? join(folder, projectFileName);
  await withProject(path, async () => {
    const project = await readProject(path);
    if (project?.context === name) return;
    if (project?.context !== undefined)
      throw new ConflictError(`${path} selected "${project.context}" during sync`);
    await writeJsonFile(path, { ...project, context: name }, 0o666);
  });
}

export async function clearGlobalContext(folder: string, name: string): Promise<void> {
  if ((await loadSettingsFile(globalSettingsPath(folder), globalSchema))?.context === name) {
    await setGlobalContext(folder, undefined);
  }
}
