import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ConfigError, ConflictError, KeychainUnavailableError } from '../core/errors.ts';
import { isNotFound } from './json-file.ts';

// Acquire account before configuration before project. Only account locks span HA requests.
export function withAccount<T>(home: string, name: string, run: () => Promise<T>) {
  // The keychain account is shared even when XDG_CONFIG_HOME differs.
  return withLock(
    join(home, '.cache', 'hactl', 'accounts', `${name}.lock`),
    `credential for "${name}"`,
    run,
    KeychainUnavailableError
  );
}

export function withConfiguration<T>(folder: string, run: () => Promise<T>) {
  return withLock(join(folder, '.hactl-config.lock'), 'configuration', run, ConfigError);
}

export function withProject<T>(path: string, run: () => Promise<T>) {
  return withLock(`${path}.lock`, 'project settings', run, ConfigError);
}

async function withLock<T>(
  path: string,
  resource: string,
  run: () => Promise<T>,
  Failure: typeof ConfigError | typeof KeychainUnavailableError
): Promise<T> {
  const owner = `${process.pid} ${randomUUID()}`;
  const deadline = Date.now() + 12_000;
  try {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    for (;;) {
      try {
        // eslint-disable-next-line no-await-in-loop -- Only one acquisition can be outstanding.
        await writeFile(path, owner, { flag: 'wx', mode: 0o600 });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (Date.now() >= deadline)
          throw new ConflictError(
            `${resource} update in progress`,
            `Wait and retry. Only if the process recorded in ${path} has stopped, remove that lock.`
          );
        // eslint-disable-next-line no-await-in-loop -- Let the owner finish before retrying.
        await delay(75);
      }
    }
  } catch (error) {
    if (error instanceof ConflictError) throw error;
    throw new Failure(`cannot lock ${resource}`, `Check permissions on ${dirname(path)}.`);
  }
  let completed = false;
  try {
    const result = await run();
    completed = true;
    return result;
  } finally {
    await release(path, owner).catch((error: unknown) => {
      if (completed && !isNotFound(error))
        throw new Failure(
          `cannot release ${resource} lock at ${path}`,
          'Inspect the saved state and lock owner before retrying.'
        );
    });
  }
}

async function release(path: string, owner: string) {
  if ((await readFile(path, 'utf8')) === owner) await unlink(path);
}
