import type { ActiveContext } from './active.ts';
import { configHash } from './config-store.ts';
import { HaError } from './errors.ts';
import type { HaSession } from './ws.ts';

export interface StoredItem {
  readonly itemId: string;
  readonly data: unknown;
  readonly hash: string;
}

export interface ItemInspection {
  /** Confirmed absent: a successful list read lacks the id. Other failures fail the read. */
  readonly absent: boolean;
  readonly item?: StoredItem | undefined;
  readonly readOnly?: string | undefined;
  readonly removes?: string | undefined;
}

export interface StorageAdapter {
  readonly kind: 'dashboard' | 'helper';
  checkId(id: string): void;
  inspect(session: HaSession, id: string): Promise<ItemInspection>;
  checkCollision(session: HaSession, id: string): Promise<void>;
  create(session: HaSession, active: ActiveContext, id: string, desired: unknown): Promise<void>;
  update(
    session: HaSession,
    active: ActiveContext,
    item: StoredItem,
    id: string,
    desired: unknown
  ): Promise<void>;
  delete(session: HaSession, active: ActiveContext, item: StoredItem, id: string): Promise<void>;
  /** The apply file form of `item.data` for the --if-hash hint; defaults to `data` itself. */
  readonly applyForm?: (data: unknown) => unknown;
}

export async function partialWrite(
  adapter: StorageAdapter,
  session: HaSession,
  id: string,
  completed: string,
  cause: { readonly message?: unknown }
): Promise<never> {
  const read = await adapter.inspect(session, id).catch(() => undefined);
  const liveHash =
    read?.item === undefined
      ? undefined
      : configHash(adapter.applyForm?.(read.item.data) ?? read.item.data);
  const hint =
    liveHash === undefined
      ? `Finish the write with \`hactl apply ${adapter.kind} ${id} --file <path>\`.`
      : `Finish the write with \`hactl apply ${adapter.kind} ${id} --file <path> --if-hash ${liveHash}\`.`;
  const detail = cause instanceof Error ? `: ${cause.message}` : '';
  throw new HaError(
    `${completed} ${adapter.kind} "${id}", but the next step failed${detail}`,
    hint
  );
}
