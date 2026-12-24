import type { LiveRead } from '../apply/types.ts';
import { startWithLimit } from '../core/util.ts';
import { syncKind, type Syncable } from '../kinds/index.ts';
import type { WriteEnv } from '../kinds/kind.ts';
import type { Target } from './workspace.ts';

/** Starts `task` for several items at once, but never over SSH. */
function start<T extends Target, R>(items: readonly T[], task: (item: T) => Promise<R>) {
  const parallel = items.filter(({ kind }) => !syncKind(kind).write.usesSsh);
  const results = startWithLimit(parallel, 8, task);
  return new Map(parallel.map((item, index) => [item, unasked(results[index]!)]));
}

/** An earlier failure can stop the command before anyone asks for this result. */
function unasked<R>(result: Promise<R>) {
  result.catch(() => undefined);
  return result;
}

/** Runs `task` ahead, while the caller takes results and the first failure in its own order. */
export function ahead<T extends Target, R>(items: readonly T[], task: (item: T) => Promise<R>) {
  const started = start(items, task);
  return (item: T) => started.get(item) ?? task(item);
}

export type ItemReader = (kind: Syncable, id: string) => Promise<LiveRead>;

/** One snapshot of the items a command inspects. Checks around a write must read again instead. */
export function itemReader(env: WriteEnv, targets: readonly Target[]): ItemReader {
  const reads = new Map<string, Promise<LiveRead>>();
  const keep = (kind: string, id: string, read: Promise<LiveRead>) => {
    reads.set(`${kind}:${id}`, read);
    return read;
  };
  const single: Target[] = [];
  for (const [name, items] of Map.groupBy(targets, ({ kind }) => kind)) {
    const ids = items.map(({ id }) => id);
    const all = ids.length > 1 ? syncKind(name).write.readMany?.(env, ids) : undefined;
    if (!all) single.push(...items);
    else
      ids.forEach((id, index) => keep(name, id, unasked(all.then((results) => results[index]!))));
  }
  const started = start(single, ({ kind, id }) => syncKind(kind).write.read(env, id));
  for (const [{ kind, id }, read] of started) keep(kind, id, read);
  return (kind, id) =>
    reads.get(`${kind.name}:${id}`) ?? keep(kind.name, id, kind.write.read(env, id));
}
