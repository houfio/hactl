import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { type } from 'arktype';
import { ConfigError } from './errors.ts';

const fixHint = 'Fix or remove the file; hactl does not rewrite a file it cannot read.';

/** Reads and validates a JSON file. Returns `undefined` when the file does not exist. */
export async function readJsonFile<T>(
  path: string,
  schema: (data: unknown) => T | type.errors
): Promise<T | undefined> {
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
    throw new ConfigError(
      `${path} is not valid JSON: ${exc instanceof Error ? exc.message : String(exc)}`,
      fixHint
    );
  }
  const result = schema(data);
  if (result instanceof type.errors) {
    throw new ConfigError(`${path}: ${result.summary}`, fixHint);
  }
  return result;
}

/** Writes JSON atomically: folder created with mode 0700, file written with mode 0600 and renamed into place. */
export async function writeJsonFile(path: string, value: unknown): Promise<void> {
  const folder = dirname(path);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const temp = join(folder, `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    await rename(temp, path);
  } catch (exc) {
    await rm(temp, { force: true });
    throw exc;
  }
}

export function isNotFound(exc: unknown): boolean {
  return exc instanceof Error && 'code' in exc && exc.code === 'ENOENT';
}
