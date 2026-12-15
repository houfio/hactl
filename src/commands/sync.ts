import { buildCommand, buildRouteMap } from '@stricli/core';
import { type HactlContext, printJson } from '../cli/context.ts';
import { UsageError } from '../core/errors.ts';
import { joinAnd, joinOr, wrapText } from '../core/util.ts';
import { isSyncKind, syncKind, syncKinds, syncWriteOrder, type SyncKind } from '../kinds/index.ts';
import { syncPull } from '../sync/pull.ts';
import { syncPush } from '../sync/push.ts';

const kindNames = joinOr(syncKinds);

const parseKind = (input: string): SyncKind => {
  if (!isSyncKind(input)) {
    throw new UsageError(`<kind> must be ${kindNames}, not "${input}"`);
  }
  return input;
};

const layoutItems = syncKinds.map((name) => {
  const kind = syncKind(name);
  const item = `${kind.sync.folder}/${kind.sync.item ?? '<id>'}`;
  return `\`${kind.write.input.type === 'dir' ? `${item}/` : `${item}.yaml`}\`${
    kind.write.input.type === 'dir' ? ' (mirrored exactly)' : ''
  }`;
});

const layout = wrapText(
  `The workspace is the current directory: ${joinAnd(
    layoutItems
  )}. Each file holds what \`hactl apply --file\` accepts for its kind, and storage configs cannot use \`!secret\`, so pulled files may hold credentials such as webhook IDs. Registry files — areas, floors, labels, devices and entities — describe the whole record: a field the file omits is cleared on push, and \`entityId\` is refused (renames happen in Home Assistant or with \`hactl apply entity\`). \`hactl-lock.json\` holds \`version: 1\` and \`items\` mapping each managed kind and id to a \`{ "hash" }\` entry — the sha256 of its file form as last pulled or pushed — plus \`"id"\`, the internal registry id, for entities so a rename in Home Assistant can be followed. The lock is how sync sees edits made on the other side. To stop managing an item, move its file or directory outside the workspace and remove its lock entry before pushing. An unlocked file can take ownership again. A missing locked file can delete the live item or fail for protected records. Without \`hactl-lock.json\` the directory is not a workspace: a bare pull, or a push with no item files, fails with config_error — \`hactl sync pull <kind> <id>\` starts one. Committing a \`.hactl.json\` ("context") in the workspace pins the target context for every clone.`,
  80
);

const orderNote = wrapText(
  `Before writing, every file is parsed and every pre-write check runs — Home Assistant validation of automation and script configs, and references, where what the same push creates (areas, floors, labels, helper and script entity ids) counts as known and what it deletes counts as unknown. Creates and updates run in the order ${syncWriteOrder
    .map((name) => syncKind(name).plural)
    .join(
      ', '
    )}; deletes in reverse. Entities and devices are never created or deleted by sync: a locked one without a file is config_error, and an unlocked file for one that does not exist is not_found — except an entity file whose entity an earlier create registers, which is planned again right before its write. When Home Assistant creates an area, floor or label under another id than its file's, the push stops naming both ids so the file can be renamed. Each operation is a verified apply and the lock is rewritten after each one, so a stopped push can be rerun.`,
  80
);

const pullCommand = buildCommand<{ force?: boolean }, [SyncKind?, string?], HactlContext>({
  docs: {
    brief: 'Write live items into the workspace and lock them',
    fullDescription: `Write live items into the workspace and lock them

${layout}

With <kind> <id>, writes the live item's file form to its workspace path
(replacing an existing file, or mirroring the live tree for a component) and
records its hash in hactl-lock.json. An item \`hactl get\` cannot read in file
form, such as a YAML-defined automation, fails as \`get\` does and writes
nothing. Every string scalar a YAML 1.1 or 1.2 parser would resolve to anything
but that string — a number, boolean, null or date — is written double-quoted.

A file that already matches the live item is left byte-for-byte untouched, so
its comments and formatting survive. The exception is a kind with a header —
devices: their files start with a generated \`# hactl: <text>\` line describing
the live item, and pull keeps even a matching file's header current by
rewriting only that line. A first line starting with \`# hactl:\` belongs to
hactl and is replaced or removed as needed; keep your own comments on other
lines. Push never writes files, so it adds no header — a hand-created file
gets one at its next pull. A file with local edits — content that no longer
matches its lock hash, or an unlocked file that differs from live — is left
alone: without arguments pull lists it in "skipped", with arguments it fails
with \`conflict\`. --force overwrites it either way.

Without arguments, refreshes every locked ID and prints
{ "pulled", "removed", "renamed", "skipped" }: removed for items HA no longer
has (file and lock entry dropped, unless the file has local edits), renamed
for a locked entity Home Assistant renamed — pull follows its registry id,
moves the file and lock entry to the new entity id, and lists it with "from".
A rename whose file has local edits or whose new id is taken is skipped (or
fails a targeted pull with \`conflict\`). A targeted pull of an entity without
a registry entry fails with \`not_found\`. Pull changes only this machine —
it never writes to Home Assistant and never invokes Git.

  hactl sync pull
  hactl sync pull automation evening_lights`
  },
  parameters: {
    flags: {
      force: {
        kind: 'boolean',
        optional: true,
        brief: 'Overwrite files with local edits instead of skipping or failing'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: `Kind: ${kindNames}`,
          placeholder: 'kind',
          parse: parseKind,
          optional: true
        },
        { brief: 'Item id', placeholder: 'id', parse: String, optional: true }
      ]
    }
  },
  async func(this: HactlContext, flags, kind, id) {
    if ((kind === undefined) !== (id === undefined)) {
      throw new UsageError('sync pull takes both <kind> and <id>, or neither');
    }
    printJson(
      this,
      await syncPull(
        this,
        kind !== undefined && id !== undefined ? { kind, id } : undefined,
        flags.force === true
      )
    );
  }
});

const pushCommand = buildCommand<
  { dryRun?: boolean; allowUnknownRefs?: boolean; force?: boolean },
  [],
  HactlContext
>({
  docs: {
    brief: 'Apply the workspace to Home Assistant in dependency order',
    fullDescription: `Apply the workspace to Home Assistant in dependency order

${layout}

Plans one \`hactl apply\` per file or lock entry: a locked file is an update or
no-op, an unlocked file is a create (an update taking ownership when HA already
has that ID), and a locked ID without a file is a delete — except entities and
devices, which sync never creates or deletes: a locked one without a file is
config_error, and a file for one that does not exist is not_found, unless a
helper, script, scene or automation in the same push registers the entity —
that file is planned again right before its write and fails then if still
absent. IDs neither locked nor present as files are never read or changed.

${orderNote}
The first failure stops the push, naming the item and how many operations
completed. On success prints { "operations", "restartRequired" }: one
{ "kind", "id", "operation" } per write and restartRequired when a component
changed — push never reloads, checks the configuration or restarts HA.

Push refuses with \`conflict\`, before writing anything, when a locked item
changed or disappeared in Home Assistant since its lock hash was recorded.
Resolve it with \`hactl sync pull <kind> <id>\` and \`git diff\`, or pass
--force to overwrite anyway. A locked entity renamed in Home Assistant is a
conflict even with --force — only \`hactl sync pull\` moves the file and lock
entry. An item edited identically on both sides is a no-op that only refreshes
the lock. Run \`hactl sync push --dry-run\` before pushing to review this.

--dry-run writes nothing — not HA, the workspace or the lock — and prints the
planned non-noop operations as a JSON array of
{ "kind", "id", "operation", "diff", "issues", "errors" }, as \`hactl apply --dry-run\`
reports them, adding "conflict": true to each one push would refuse and
"pending": true to an entity write planned again right before it runs.

  hactl sync push --dry-run
  hactl sync push`
  },
  parameters: {
    flags: {
      dryRun: {
        kind: 'boolean',
        optional: true,
        brief: 'Print the planned operations without writing'
      },
      allowUnknownRefs: {
        kind: 'boolean',
        optional: true,
        brief: 'Write even when a referenced id does not exist'
      },
      force: {
        kind: 'boolean',
        optional: true,
        brief: 'Write even when an item changed in Home Assistant'
      }
    },
    positional: { kind: 'tuple', parameters: [] }
  },
  async func(this: HactlContext, flags) {
    printJson(this, await syncPush(this, flags));
  }
});

export const syncRoutes = buildRouteMap({
  routes: { pull: pullCommand, push: pushCommand },
  docs: {
    brief: 'Keep workspace files and Home Assistant items in sync',
    fullDescription: `Keep workspace files and Home Assistant items in sync

${layout}

\`hactl sync pull\` writes live items into the workspace and locks them;
\`hactl sync push\` applies the workspace to Home Assistant. The lock hashes
make both sides visible: push reports \`conflict\` for items that changed or
vanished in Home Assistant, and pull skips files with local edits — \`--force\`
overrides either check, and \`sync push --dry-run\` previews it all. hactl
keeps no state outside the workspace, never invokes Git and never reloads or
restarts: the files, the lock and Home Assistant are all there is. Keep the
workspace's \`.hactl.json\` committed so every clone targets the same context.

  hactl sync pull automation evening_lights
  hactl sync pull
  hactl sync push --dry-run
  hactl sync push`
  }
});
