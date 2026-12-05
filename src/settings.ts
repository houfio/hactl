import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type } from 'arktype';
import { ConfigError } from './errors.ts';
import { isNotFound, readJsonFile, writeJsonFile } from './json-file.ts';
import { configFolder, globalSettingsPath } from './paths.ts';

/** Any folder may set these, so nothing here may affect where a token goes, how a host is reached, or what runs. */
export const settingsSchema = type({ '+': 'reject', 'context?': 'string > 0' });
type Settings = typeof settingsSchema.infer;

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
  return new ConfigError(`${path}: ${exc instanceof Error ? exc.message : String(exc)}`);
}

async function loadSettingsFile(path: string): Promise<Settings | undefined> {
  try {
    return await readJsonFile(path, settingsSchema);
  } catch (exc) {
    throw exc instanceof ConfigError ? exc : settingsIoError(path, exc);
  }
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
  const files = [
    ...(projectPath === undefined ? [] : [{ source: 'project', path: projectPath } as const]),
    {
      source: 'global',
      path: globalSettingsPath(configFolder(environment.env, environment.homedir))
    } as const
  ];
  const names = await Promise.all(
    files.map(async (file) =>
      planned?.source === file.source ? planned.name : (await loadSettingsFile(file.path))?.context
    )
  );
  const index = names.findIndex((name) => name !== undefined);
  const file = files[index];
  const name = names[index];
  return file === undefined || name === undefined ? undefined : { name, ...file };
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
  // An invalid file is reported, not overwritten.
  await loadSettingsFile(path);
  const selection = await loadSelection(environment, { name, source: 'project', path });
  // Not secret, and often committed, so it gets the same mode as any other project file.
  await writeJsonFile(path, { context: name }, 0o666);
  return selection;
}

export async function clearGlobalContext(folder: string, name: string): Promise<void> {
  if ((await loadSettingsFile(globalSettingsPath(folder)))?.context === name) {
    await setGlobalContext(folder, undefined);
  }
}
