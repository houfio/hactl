import { randomUUID } from 'node:crypto';
import { link, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { ConfigError, ConflictError } from '../core/errors.ts';
import { errorMessage, jsonText, sha256 } from '../core/util.ts';
import { syncKind, type SyncKind } from '../kinds/index.ts';
import { writeJsonFile } from '../local/json-file.ts';
import { lockName, readLock, lockDocument, type SyncLock } from './lock.ts';
import { withRoot, type WorkspaceOptions } from './root.ts';
import { inspectFolder, inspectPath, itemPath } from './workspace.ts';

const guardName = '.hactl-sync.guard';
const busy = () =>
  new ConflictError(
    `workspace busy: ${guardName}`,
    `Wait for the writer. If you are sure it stopped, for example on another machine, remove ${guardName} and run hactl sync status.`
  );

/** The content of a guard whose process ended without removing it. */
async function abandonedGuard(guard: string): Promise<string | undefined> {
  if (!(await inspectPath(guard))?.isFile()) return;
  const content = await readFile(guard, 'utf8').catch(() => '');
  const [pid = '', host] = content.split(' ');
  // A process ID says nothing about a process on another machine.
  if (host !== hostname() || !/^[1-9]\d*$/.test(pid)) return;
  try {
    process.kill(Number(pid), 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return content;
  }
}

/** Moves an abandoned guard away, unless another writer replaced it in the meantime. */
async function clearAbandoned(guard: string): Promise<void> {
  const abandoned = await abandonedGuard(guard);
  if (abandoned === undefined) throw busy();
  const aside = `${guard}.${randomUUID()}`;
  await rename(guard, aside).catch(() => {
    throw busy();
  });
  const cleared = (await readFile(aside, 'utf8')) === abandoned;
  if (!cleared) await link(aside, guard).catch(() => undefined);
  await rm(aside);
  if (!cleared) throw busy();
}

async function createGuard(guard: string, owner: string): Promise<void> {
  const create = () =>
    writeFile(guard, owner, { flag: 'wx', mode: 0o600 }).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'EEXIST') return false;
        throw new ConfigError(`Cannot guard workspace: ${error.message}`);
      }
    );
  if (await create()) return;
  await clearAbandoned(guard);
  if (!(await create())) throw busy();
}

export async function watchItem(root: string, name: SyncKind, id: string) {
  const kind = syncKind(name);
  await inspectFolder(root, kind);
  const label = itemPath(name, id);
  const file = join(root, label);
  const stat = await inspectPath(file);
  const unchanged = await watchPath(file, !!stat);
  if (stat && stat.isDirectory() !== (kind.write.input.type === 'dir'))
    throw new ConfigError(`Unexpected file type: ${label}`);
  const check = async () => {
    await inspectFolder(root, kind);
    await unchanged();
  };
  return { label, file, stat, check };
}

// Canonical hashes intentionally ignore comments and caches; late edits must not.
async function fingerprint(path: string): Promise<string | undefined> {
  const stat = await inspectPath(path);
  if (!stat) return undefined;
  if (stat.isFile()) return sha256(await readFile(path));
  if (!stat.isDirectory()) throw new ConfigError(`Unsafe workspace path "${path}"`);
  const entries = [];
  for (const name of (await readdir(path)).sort()) {
    // eslint-disable-next-line no-await-in-loop -- Bound open files in component trees.
    entries.push([name, await fingerprint(join(path, name))]);
  }
  return sha256(JSON.stringify(entries));
}

async function watchPath(path: string, expectedPresent?: boolean) {
  const before = await fingerprint(path);
  if (expectedPresent !== undefined && expectedPresent !== (before !== undefined)) {
    throw new ConflictError(
      `"${path}" appeared or disappeared during workspace scan`,
      'Inspect the workspace and preview again.'
    );
  }
  return async () => {
    if (before !== (await fingerprint(path))) {
      throw new ConflictError(
        `"${path}" changed during sync`,
        'Inspect the local changes and preview again.'
      );
    }
  };
}

export async function removeLocal(root: string, path: string) {
  const stat = await inspectPath(path);
  if (!stat) return;
  if (stat.isFile()) return rm(path);
  if (!stat.isDirectory()) throw new ConfigError(`Unsafe workspace path "${path}"`);
  const detached = join(root, `.hactl-removed-${randomUUID()}`);
  await rename(path, detached);
  await rm(detached, { recursive: true }).catch((error: unknown) => {
    throw new ConfigError(`Inspect leftover tree "${detached}": ${errorMessage(error)}`);
  });
}

export interface Workspace {
  root: string;
  stored: SyncLock | undefined;
  check(): Promise<void>;
  save(lock: SyncLock): Promise<void>;
}

export async function withWorkspace<T>(
  cwd: string,
  options: WorkspaceOptions,
  run: (workspace: Workspace) => Promise<T>
) {
  return withRoot(cwd, options, (root, check) =>
    guardWorkspace(root, check, options.readOnly, run)
  );
}

async function guardWorkspace<T>(
  root: string,
  checkRoot: () => Promise<void>,
  readOnly: boolean,
  run: (workspace: Workspace) => Promise<T>
) {
  const guard = join(root, guardName);
  const owner = `${process.pid} ${hostname()} ${randomUUID()}`;
  const ownsGuard = async () =>
    (await inspectPath(guard))?.isFile() && (await readFile(guard, 'utf8')) === owner;
  const blocked = async () =>
    readOnly
      ? (await inspectPath(guard)) && (await abandonedGuard(guard)) === undefined
      : !(await ownsGuard());
  if (!readOnly) await createGuard(guard, owner);
  try {
    const lockPath = join(root, lockName);
    const stat = await inspectPath(lockPath);
    if (stat && !stat.isFile()) throw new ConfigError('hactl-lock.json must be a regular file');
    let expected = await fingerprint(lockPath);
    const check = async () => {
      await checkRoot();
      if (await blocked()) throw busy();
      if (expected !== (await fingerprint(lockPath)))
        throw new ConflictError(
          'hactl-lock.json changed during sync',
          'Inspect the lock and run hactl sync status before retrying.'
        );
    };
    await check();
    const stored = await readLock(root);
    const result = await run({
      root,
      stored,
      check,
      async save(lock) {
        if (readOnly) throw new Error('Cannot checkpoint a preview');
        await check();
        const document = lockDocument(lock);
        const next = sha256(jsonText(document));
        if (next === expected) return;
        try {
          await writeJsonFile(lockPath, document, 0o666);
        } catch (error) {
          throw new ConfigError(
            `Cannot checkpoint hactl-lock.json: ${errorMessage(error)}`,
            'Inspect hactl sync status before retrying.'
          );
        }
        expected = next;
        await check();
      }
    });
    await check();
    return result;
  } finally {
    if (!readOnly) {
      await checkRoot();
      if (await ownsGuard()) await rm(guard);
    }
  }
}
