import { randomUUID } from 'node:crypto';
import { link, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ConflictError } from './errors.ts';
import { jsonText } from './util.ts';

export const jsonBytes = (value: unknown) => Buffer.from(jsonText(value));

async function syncDir(directory: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function privateDir(directory: string): Promise<void> {
  const firstCreated = await mkdir(directory, { mode: 0o700, recursive: true });
  if (firstCreated === undefined) return;
  for (let parent = dirname(directory); ; parent = dirname(parent)) {
    // eslint-disable-next-line no-await-in-loop -- Flush directory entries from child to parent.
    await syncDir(parent);
    if (parent === dirname(firstCreated)) break;
  }
}

export async function replaceBytes(path: string, bytes: Buffer, create = false): Promise<void> {
  const dir = dirname(path);
  const temp = join(dir, `.hactl-sync-${randomUUID()}.tmp`);
  try {
    const handle = await open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (create) await link(temp, path);
    else await rename(temp, path);
    await syncDir(dir);
  } finally {
    await rm(temp, { force: true });
  }
}

export async function save(path: string, data: unknown): Promise<void> {
  await privateDir(dirname(path));
  await replaceBytes(path, jsonBytes(data));
}

export async function remove(path: string): Promise<void> {
  await rm(path, { force: true });
  await syncDir(dirname(path));
}

function livePid(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    return true;
  }
}

export async function locked<T>(folder: string, key: string, run: () => Promise<T>): Promise<T> {
  const dir = join(folder, 'locks', key);
  await privateDir(dir);
  const name = `${process.pid}-${randomUUID()}`;
  const path = join(dir, name);
  // Publish before inspecting contenders: concurrent acquirers can both refuse, never both win.
  await mkdir(path, { mode: 0o700 });
  try {
    for (const other of await readdir(dir)) {
      if (other === name) continue;
      const pid = Number(other.split('-')[0]);
      if (Number.isSafeInteger(pid) && pid > 0 && !livePid(pid)) continue;
      throw new ConflictError('another sync operation holds this workspace or target lock');
    }
    return await run();
  } finally {
    await rm(path, { recursive: true, force: true });
  }
}
