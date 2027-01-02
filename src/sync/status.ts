import { join } from 'node:path';
import type { ResourceEnv } from '../apply/types.ts';
import { mapWithLimit } from '../core/util.ts';
import { withHa } from '../ha/http.ts';
import { syncKind, syncKinds, type SyncKind } from '../kinds/index.ts';
import { itemReader } from './ahead.ts';
import { changesOf, compare, localChange } from './changes.ts';
import { workspaceContext } from './context.ts';
import { withWorkspace, type Workspace } from './guard.ts';
import { selectedItems, type Selection } from './selection.ts';
import {
  checkTarget,
  inspectPath,
  itemPath,
  localHash,
  scanWorkspace,
  validId,
  type Target
} from './workspace.ts';

async function unmanagedItems(
  context: ResourceEnv,
  workspace: Workspace,
  name: SyncKind | undefined,
  all: boolean
) {
  const { root, stored } = workspace;
  const files = await scanWorkspace(root);
  const selected = name ? [name] : syncKinds.filter((k) => !syncKind(k).write.usesSsh);
  const active = await workspaceContext(
    context,
    workspace,
    'read',
    name && syncKind(name).write.usesSsh ? 'both' : 'api',
    true
  );
  return withHa(
    context,
    async (ha) => {
      const rows = [];
      for (const kind of selected) {
        const target = syncKind(kind);
        const locked = stored?.[kind] ?? {};
        const known = new Set([
          ...Object.keys(locked),
          ...files.filter((f) => f.kind === kind).map((f) => f.id)
        ]);
        const tracked = new Set(Object.values(locked).map((entry) => entry.id));
        // eslint-disable-next-line no-await-in-loop -- Limit reads across inventories as well as within each one.
        const candidates = await target.sync.inventory({ ...ha, context });
        const pending = candidates.filter(
          ({ id, stableId, fields }) =>
            (all || fields?.length !== 0) &&
            validId(target, id) &&
            !known.has(id) &&
            (!stableId || !tracked.has(stableId))
        );
        // eslint-disable-next-line no-await-in-loop -- Do not open every inventory at once.
        const checked = await mapWithLimit(pending, 8, async (item) =>
          item.verify && !(await item.verify()) ? undefined : item
        );
        const found = new Map(checked.flatMap((item) => (item ? [[item.id, item.fields]] : [])));
        for (const id of [...found.keys()].sort()) {
          const fields = found.get(id);
          rows.push({ kind, id, remote: 'added', ...(fields && { fields }) });
        }
      }
      return rows;
    },
    active
  );
}

export async function syncStatus(
  context: ResourceEnv,
  selection: Selection = {},
  all = false,
  unmanaged = false
) {
  return withWorkspace(context.cwd, { readOnly: true }, async (workspace) => {
    const { kind: only } = selection;
    if (unmanaged) return unmanagedItems(context, workspace, only, all);
    const { root, stored } = workspace;
    const items = await selectedItems(workspace, selection);
    if (!items.length) return [];
    items.sort(
      (a, b) =>
        syncKinds.indexOf(a.kind) - syncKinds.indexOf(b.kind) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
    const inputs: (Target & { file: string | undefined })[] = [];
    for (const { kind, id, path } of items)
      // eslint-disable-next-line no-await-in-loop -- Validate local inputs in output order before connecting.
      inputs.push({ kind, id, file: path && (await localHash({ kind, id, path })) });
    const active = await workspaceContext(
      context,
      workspace,
      'read',
      only && syncKind(only).write.usesSsh ? 'both' : 'api'
    );
    const reachable = ({ kind }: Target) => !!active.context.ssh || !syncKind(kind).write.usesSsh;
    return withHa(
      context,
      async ({ session, read }) => {
        const env = { context, active, session, read };
        const readItem = itemReader(env, inputs.filter(reachable));
        const rows = [];
        /* eslint-disable no-await-in-loop -- Fail deterministically and bound HA requests. */
        for (const { file, ...target } of inputs) {
          const { kind, id } = target;
          const entry = stored?.[kind]?.[id];
          if (!reachable(target)) {
            const { local } = entry
              ? localChange(entry, file)
              : changesOf(undefined, undefined, file);
            rows.push({
              ...target,
              ...(local && { local }),
              remote: 'unknown',
              reason: 'ssh_not_configured'
            });
            continue;
          }
          const { changes } = await compare(env, target, entry, file, readItem);
          if (changes.newId !== undefined) {
            checkTarget(kind, changes.newId);
            const occupied =
              stored?.[kind]?.[changes.newId] !== undefined ||
              !!(await inspectPath(join(root, itemPath(kind, changes.newId))));
            rows.push({ ...target, ...changes, ...(occupied && { occupied: true }) });
          } else if (all || changes.local || changes.remote) rows.push({ ...target, ...changes });
        }
        /* eslint-enable no-await-in-loop */
        return rows;
      },
      active
    );
  });
}
