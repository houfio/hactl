import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ConflictError, KeychainUnavailableError } from '../../core/errors.ts';

// The keychain account is shared even when XDG_CONFIG_HOME differs.
export async function withAccount<T>(
  home: string,
  name: string,
  run: () => Promise<T>
): Promise<T> {
  const folder = join(home, '.cache', 'hactl', 'accounts');
  const path = join(folder, `${name}.lock`);
  const deadline = Date.now() + 12_000;
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    for (;;) {
      try {
        // eslint-disable-next-line no-await-in-loop -- Only one acquisition can be outstanding.
        await writeFile(path, String(process.pid), { flag: 'wx', mode: 0o600 });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (Date.now() >= deadline)
          throw new ConflictError(
            `credential update in progress for "${name}"`,
            `Wait and retry. Only if the process recorded in ${path} has stopped, remove that lock.`
          );
        // eslint-disable-next-line no-await-in-loop -- Let the owner finish before retrying.
        await delay(75);
      }
    }
  } catch (error) {
    if (error instanceof ConflictError) throw error;
    throw new KeychainUnavailableError(
      `cannot lock account "${name}"`,
      `Check permissions on ${folder}.`
    );
  }
  try {
    return await run();
  } finally {
    await unlink(path);
  }
}
