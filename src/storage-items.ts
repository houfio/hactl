import type { ActiveContext } from './active.ts';
import { liveReferences, unknownRefs } from './commands/config-refs.ts';
import { checkLiveGuard, issueList } from './commands/guard.ts';
import {
  backUp,
  configDiff,
  configHash,
  referencesOf,
  referencesOfDashboard,
  rollbackHint
} from './config-store.ts';
import { printJson, type HactlContext } from './context.ts';
import { ConflictError, HaError, NotFoundError } from './errors.ts';
import { withHa } from './ha.ts';
import { compact } from './resources.ts';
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
}

export interface StorageFlags {
  readonly dryRun?: boolean;
  readonly ifHash?: string;
  readonly ifAbsent?: boolean;
}

export interface PreparedWrite {
  readonly desired?: unknown;
  readonly extra?: Readonly<Record<string, unknown>>;
}

export async function partialWrite(
  adapter: StorageAdapter,
  session: HaSession,
  id: string,
  completed: string,
  cause: { readonly message?: unknown }
): Promise<never> {
  const read = await adapter.inspect(session, id).catch(() => undefined);
  const liveHash = read?.item?.hash;
  const hint =
    liveHash === undefined
      ? `Finish the write with \`hactl apply ${adapter.kind} ${id}\`.`
      : `Finish the write with \`hactl apply ${adapter.kind} ${id} --if-hash ${liveHash}\`.`;
  const detail = cause instanceof Error ? `: ${cause.message}` : '';
  throw new HaError(
    `${completed} ${adapter.kind} "${id}", but the next step failed${detail}`,
    hint
  );
}

const getCommand = (adapter: StorageAdapter): string =>
  adapter.kind === 'dashboard' ? 'dashboards' : 'helpers';

export async function applyStorage(
  context: HactlContext,
  active: ActiveContext,
  flags: StorageFlags & { readonly delete?: boolean },
  adapter: StorageAdapter,
  id: string,
  prepare: (read: ItemInspection, session: HaSession) => Promise<PreparedWrite>
): Promise<void> {
  adapter.checkId(id);
  const reviewHint = `Review the ${adapter.kind} with \`hactl get ${getCommand(adapter)} ${id}\` before retrying.`;
  const guardText = (forDelete: boolean) => ({
    name: `${adapter.kind} "${id}"`,
    absent: 'does not exist',
    present: 'exists',
    hint: reviewHint,
    absentHint: `Check the id, or pass --if-absent to create the ${adapter.kind}.`,
    presentHint: forDelete
      ? `Pass --if-hash with the ${adapter.kind}'s current hash to delete it.`
      : `Pass --if-hash with the ${adapter.kind}'s current hash to update it.`
  });
  await withHa(
    context,
    async ({ session }) => {
      const read = await adapter.inspect(session, id);
      if (read.readOnly !== undefined) {
        throw new ConflictError(
          `${adapter.kind} "${id}" is ${read.readOnly} and cannot be written with hactl apply`,
          reviewHint
        );
      }
      if (flags.delete === true && read.absent) {
        throw new NotFoundError(`${adapter.kind} "${id}" does not exist`);
      }
      checkLiveGuard(
        read.absent ? null : (read.item?.hash ?? null),
        flags,
        guardText(flags.delete === true)
      );
      const prepared =
        flags.delete === true ? { desired: undefined } : await prepare(read, session);
      const desiredHash = prepared.desired === undefined ? undefined : configHash(prepared.desired);
      const operation =
        flags.delete === true
          ? 'delete'
          : read.absent
            ? 'create'
            : desiredHash !== undefined && desiredHash === read.item?.hash
              ? 'noop'
              : 'update';
      if (operation === 'create') {
        await adapter.checkCollision(session, id);
      }
      if (flags.dryRun === true) {
        printJson(
          context,
          compact({
            operation,
            kind: adapter.kind,
            id,
            currentHash: read.item?.hash,
            absent: read.absent ? true : undefined,
            nextHash: desiredHash,
            diff: configDiff(
              (read.item?.data as Record<string, unknown> | undefined) ?? {},
              (prepared.desired as Record<string, unknown> | undefined) ?? {}
            ),
            removes: operation === 'delete' ? read.removes : undefined,
            ...(prepared.extra ?? {})
          })
        );
        return;
      }
      if (operation === 'noop') {
        printJson(
          context,
          compact({
            operation,
            kind: adapter.kind,
            id,
            hash: read.item?.hash,
            verified: true
          })
        );
        return;
      }
      const rechecked = await adapter.inspect(session, id);
      if (rechecked.readOnly !== undefined) {
        throw new ConflictError(
          `${adapter.kind} "${id}" is ${rechecked.readOnly} and cannot be written with hactl apply`,
          reviewHint
        );
      }
      if (operation === 'delete' && rechecked.absent) {
        throw new NotFoundError(`${adapter.kind} "${id}" does not exist`);
      }
      checkLiveGuard(
        rechecked.absent ? null : (rechecked.item?.hash ?? null),
        flags,
        guardText(flags.delete === true)
      );
      if (operation === 'create') {
        await adapter.checkCollision(session, id);
      }
      let backupId: string | undefined;
      if (rechecked.item !== undefined) {
        backupId = await backUp(context, active, {
          kind: adapter.kind,
          version: 2,
          id,
          config: rechecked.item.data
        });
      }
      if (operation === 'delete') {
        await adapter.delete(session, active, rechecked.item!, id);
        const gone = await adapter.inspect(session, id);
        if (!gone.absent) {
          throw new HaError(
            `${adapter.kind} "${id}" is still listed after the delete`,
            rollbackHint(backupId)
          );
        }
      } else if (operation === 'create') {
        await adapter.create(session, active, id, prepared.desired);
      } else {
        await adapter.update(session, active, rechecked.item!, id, prepared.desired);
      }
      let hash: string | undefined;
      if (operation !== 'delete') {
        const saved = await adapter.inspect(session, id);
        if (saved.absent || saved.item === undefined || saved.item.hash !== desiredHash) {
          throw new HaError(
            `the written ${adapter.kind} "${id}" does not match what was sent`,
            rollbackHint(backupId)
          );
        }
        hash = saved.item.hash;
      }
      printJson(
        context,
        compact({
          operation,
          kind: adapter.kind,
          id,
          hash,
          backupId,
          verified: true
        })
      );
    },
    active
  );
}

export async function rollbackStorage(
  context: HactlContext,
  active: ActiveContext,
  flags: StorageFlags,
  adapter: StorageAdapter,
  backupId: string,
  id: string,
  config: unknown
): Promise<void> {
  const previewHint = `Review the live ${adapter.kind} with \`hactl rollback ${backupId} --dry-run\` before retrying.`;
  const desiredHash = configHash(config);
  await withHa(
    context,
    async ({ session }) => {
      const read = await adapter.inspect(session, id);
      if (read.readOnly !== undefined) {
        throw new ConflictError(
          `${adapter.kind} "${id}" is ${read.readOnly} and cannot be restored with hactl rollback`,
          previewHint
        );
      }
      if (flags.dryRun === true) {
        const refBody = adapter.kind === 'dashboard' ? (config as { body?: unknown }).body : config;
        const collect = adapter.kind === 'dashboard' ? referencesOfDashboard : referencesOf;
        const refs = collect(refBody);
        const issues = refs.length === 0 ? [] : unknownRefs(refs, await liveReferences(session));
        printJson(
          context,
          compact({
            operation: 'rollback',
            kind: adapter.kind,
            id,
            currentHash: read.item?.hash,
            currentAbsent: read.absent ? true : undefined,
            nextHash: desiredHash,
            diff: configDiff(
              (read.item?.data as Record<string, unknown> | undefined) ?? {},
              (config as Record<string, unknown> | undefined) ?? {}
            ),
            issues: issueList(issues)
          })
        );
        return;
      }
      checkLiveGuard(read.absent ? null : (read.item?.hash ?? null), flags, {
        name: `${adapter.kind} "${id}"`,
        absent: 'does not exist',
        present: 'exists',
        hint: previewHint,
        absentHint: `Pass --if-absent to recreate the deleted ${adapter.kind}.`,
        presentHint: `Recreate a deleted ${adapter.kind} with --if-absent, or review the live hash.`
      });
      if (read.absent) {
        await adapter.checkCollision(session, id);
        await adapter.create(session, active, id, config);
      } else {
        await adapter.update(session, active, read.item!, id, config);
      }
      const saved = await adapter.inspect(session, id);
      if (saved.absent || saved.item === undefined || saved.item.hash !== desiredHash) {
        throw new HaError(
          `the restored ${adapter.kind} "${id}" does not match the backup`,
          `The backup file is still in the state folder. ${previewHint}`
        );
      }
      printJson(
        context,
        compact({
          operation: 'rollback',
          kind: adapter.kind,
          id,
          hash: saved.item.hash,
          verified: true
        })
      );
    },
    active
  );
}
