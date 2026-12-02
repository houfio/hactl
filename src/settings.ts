import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type } from 'arktype';
import { isNotFound, readJsonFile, writeJsonFile } from './json-file.ts';
import { configFolder, globalSettingsPath } from './paths.ts';

/** Any folder may set these, so nothing here may affect where a token goes, how a host is reached, or what runs. */
export const settingsSchema = type({ '+': 'reject', 'context?': 'string > 0' });
export type Settings = typeof settingsSchema.infer;

export const projectFileName = '.hactl.json';

/** The selected context and the file that selects it. */
export interface Selection {
  readonly name: string;
  readonly source: 'project' | 'global';
  readonly path: string;
}

export async function findProjectFile(cwd: string): Promise<string | undefined> {
  const candidates = [join(cwd, projectFileName)];
  for (let folder = cwd; dirname(folder) !== folder; folder = dirname(folder)) {
    candidates.push(join(dirname(folder), projectFileName));
  }
  const isFile = await Promise.all(
    candidates.map((candidate) =>
      stat(candidate).then(
        (stats) => stats.isFile(),
        (exc: unknown) => {
          if (isNotFound(exc)) {
            return false;
          }
          throw exc;
        }
      )
    )
  );
  return candidates[isFile.indexOf(true)];
}

export async function loadSettingsFile(path: string): Promise<Settings | undefined> {
  return readJsonFile(path, settingsSchema);
}

export interface SettingsEnvironment {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly homedir: string;
}

/** The nearest `.hactl.json` that selects a context wins over the global `config.json`. */
export async function loadSelection(
  environment: SettingsEnvironment
): Promise<Selection | undefined> {
  const projectPath = await findProjectFile(environment.cwd);
  const files = [
    ...(projectPath === undefined ? [] : [{ source: 'project', path: projectPath } as const]),
    {
      source: 'global',
      path: globalSettingsPath(configFolder(environment.env, environment.homedir))
    } as const
  ];
  const names = await Promise.all(
    files.map(async (file) => (await loadSettingsFile(file.path))?.context)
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
export async function setProjectContext(cwd: string, name: string): Promise<void> {
  const path = join(cwd, projectFileName);
  // An invalid file is reported, not overwritten.
  await loadSettingsFile(path);
  // Not secret, and often committed, so it gets the same mode as any other project file.
  await writeJsonFile(path, { context: name }, 0o666);
}

export async function clearGlobalContext(folder: string, name: string): Promise<void> {
  if ((await loadSettingsFile(globalSettingsPath(folder)))?.context === name) {
    await setGlobalContext(folder, undefined);
  }
}
