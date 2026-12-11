import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { lstat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { type } from 'arktype';
import { ConfigError } from './errors.ts';
import { errorMessage, jsonText } from './util.ts';

export type Schema<T> = (data: unknown) => T | type.errors;

/** `undefined` when the file does not exist. */
export async function readJsonFile<T>(path: string, schema: Schema<T>): Promise<T | undefined> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (exc) {
    if (isNotFound(exc)) {
      return undefined;
    }
    throw exc;
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (exc) {
    throw new ConfigError(`${path} is not valid JSON: ${errorMessage(exc)}`);
  }
  const result = schema(data);
  if (result instanceof type.errors) {
    throw new ConfigError(`${path}: ${result.summary}`);
  }
  return result;
}

/** Writes `text` atomically. A missing folder is created with mode 0700; `mode` is subject to the umask. */
export async function writeTextFile(path: string, text: string, mode = 0o600): Promise<void> {
  const folder = dirname(path);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const temp = join(folder, `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temp, text, { mode, flag: 'wx' });
    await rename(temp, path);
  } catch (exc) {
    await rm(temp, { force: true });
    throw exc;
  }
}

/** Writes JSON atomically, with the same folder and mode rules as {@link writeTextFile}. */
export function writeJsonFile(path: string, value: unknown, mode = 0o600): Promise<void> {
  return writeTextFile(path, jsonText(value), mode);
}

export function isNotFound(exc: unknown): boolean {
  return exc instanceof Error && 'code' in exc && exc.code === 'ENOENT';
}

export async function pathExists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    (error: unknown) => {
      if (isNotFound(error)) return false;
      throw error;
    }
  );
}
