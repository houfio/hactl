import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type } from 'arktype';
import { isNotFound, readJsonFile, writeJsonFile } from './json-file.ts';
import { configFolder, globalSettingsPath } from './paths.ts';

/** Any folder may set these, so nothing here may affect where a token goes, how a host is reached, or what runs. */
export const settingsSchema = type({ '+': 'reject', 'context?': 'string > 0' });
export type Settings = typeof settingsSchema.infer;
export type SettingKey = keyof Settings & string;
export const settingKeys = ['context'] as const satisfies readonly SettingKey[];

export const projectFileName = '.hactl.json';

export type Source = 'flag' | 'env' | 'project' | 'global' | 'default';

export interface ResolvedSetting {
  readonly value: string | undefined;
  readonly source: Source;
  readonly path?: string;
}

export type ResolvedSettings = { readonly [K in SettingKey]: ResolvedSetting };

export interface SettingsFile {
  readonly path: string;
  readonly settings: Settings;
}

export interface Layers {
  readonly flags: Partial<Record<SettingKey, string | undefined>>;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly project: SettingsFile | undefined;
  readonly global: SettingsFile;
}

/** `context` → `HACTL_CONTEXT`, `fooBar` → `HACTL_FOO_BAR`. */
export function envName(key: SettingKey): string {
  return `HACTL_${key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()}`;
}

/** Highest layer wins per key: flag, environment, nearest project file, global file, default. */
export function resolveSettings(layers: Layers): ResolvedSettings {
  const resolve = (key: SettingKey): ResolvedSetting => {
    const flag = layers.flags[key];
    if (flag !== undefined) {
      return { value: flag, source: 'flag' };
    }
    const env = layers.env[envName(key)];
    if (env !== undefined && env !== '') {
      return { value: env, source: 'env' };
    }
    const project = layers.project?.settings[key];
    if (layers.project !== undefined && project !== undefined) {
      return { value: project, source: 'project', path: layers.project.path };
    }
    const global = layers.global.settings[key];
    if (global !== undefined) {
      return { value: global, source: 'global', path: layers.global.path };
    }
    return { value: undefined, source: 'default' };
  };
  return { context: resolve('context') };
}

export function describeSource(key: SettingKey, setting: ResolvedSetting): string {
  switch (setting.source) {
    case 'flag':
      return `--${key}`;
    case 'env':
      return envName(key);
    case 'project':
    case 'global':
      return setting.path ?? setting.source;
    case 'default':
      return 'default';
    default: {
      const exhaustive: never = setting.source;
      return exhaustive;
    }
  }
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

export async function loadSettings(
  environment: SettingsEnvironment,
  flags: Layers['flags']
): Promise<ResolvedSettings> {
  const globalPath = globalSettingsPath(configFolder(environment.env, environment.homedir));
  const projectPath = await findProjectFile(environment.cwd);
  const project = projectPath === undefined ? undefined : await loadSettingsFile(projectPath);
  return resolveSettings({
    flags,
    env: environment.env,
    project:
      projectPath === undefined || project === undefined
        ? undefined
        : { path: projectPath, settings: project },
    global: { path: globalPath, settings: (await loadSettingsFile(globalPath)) ?? {} }
  });
}

/** `undefined` removes a key. */
export async function updateGlobalSettings(
  folder: string,
  update: Partial<Record<SettingKey, string | undefined>>
): Promise<void> {
  const path = globalSettingsPath(folder);
  const current: Record<string, string> = { ...((await loadSettingsFile(path)) ?? {}) };
  for (const key of settingKeys) {
    if (key in update) {
      const value = update[key];
      if (value === undefined) {
        delete current[key];
      } else {
        current[key] = value;
      }
    }
  }
  await writeJsonFile(path, current);
}
