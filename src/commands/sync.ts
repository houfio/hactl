import { buildCommand, buildRouteMap } from '@stricli/core';
import { type HactlContext, printJson } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { joinAnd, joinOr } from '../core/util.ts';
import {
  isSyncKind,
  syncKind,
  syncKinds,
  syncWriteOrder,
  targetId,
  type SyncKind
} from '../kinds/index.ts';
import { syncPull } from '../sync/pull.ts';
import { syncPush } from '../sync/push.ts';
import { forget, syncStatus } from '../sync/status.ts';

const kindNames = joinOr(syncKinds);
const singletons = syncKinds.filter((name) => syncKind(name).singleton).join(', ');

const parseKind = (input: string): SyncKind => {
  if (!isSyncKind(input)) {
    throw new UsageError(`<kind> must be ${kindNames}, not "${input}"`);
  }
  return input;
};

const layoutItems = syncKinds.map((name) => {
  const kind = syncKind(name);
  if (kind.singleton) return `\`${kind.singleton.path}\``;
  const item = `${kind.sync.folder}/${kind.sync.item ?? '<id>'}`;
  return `\`${kind.write.input.type === 'dir' ? `${item}/` : `${item}.yaml`}\`${
    kind.write.input.type === 'dir' ? ' (mirrored exactly)' : ''
  }`;
});

const ownership = `An unlocked file can take ownership without writing if it matches HA. Different content blocks the batch unless forced. A missing locked file can delete the live item or fail for protected records. To stop managing an item, use hactl sync forget <kind> <id>.`;
const sensitive = `Storage configs cannot use !secret. Files may contain credentials such as webhook IDs. Check hactl ctx list before syncing. Commit .hactl.json to select a profile for the project; HACTL_CONTEXT takes precedence.`;
const layout = `Use the current directory. Files: ${joinAnd(layoutItems)}. See hactl apply <kind> --help for each input. Components need SSH and mirror exactly; stored configs need an admin token.`;
const lock = `hactl-lock.json (version 1) maps kind and ID under items to the last pulled or pushed hash (sha256 of file form). Entities also record the internal registry id to follow renames. Start with hactl sync pull <kind> <id>. Without a lock, untargeted pull and push without files fail with config_error.`;

const preview = {
  kind: 'boolean',
  optional: true,
  brief: 'Print the plan without writing'
} as const;
const kindArg = {
  brief: `Kind: ${kindNames}. No ID for ${singletons}.`,
  placeholder: 'kind',
  parse: parseKind
};
const idArg = { brief: 'Item ID, as in the workspace path', placeholder: 'id', parse: String };
const optionalTarget = {
  kind: 'tuple',
  parameters: [
    { ...kindArg, optional: true },
    { ...idArg, optional: true }
  ]
} as const;

const statusCommand = buildCommand<{ all?: boolean }, [SyncKind?, string?], HactlContext>({
  docs: {
    brief: 'Compare workspace files, the last sync and live HA',
    fullDescription: page({
      notice: 'Read only. Compares files and locked IDs, not every HA item. Components need SSH.',
      examples: ['hactl sync status', 'hactl sync status automation evening --all'],
      details: `Use the current directory. Filter by kind or by kind and ID. Use an admin token for stored configs. No lock and no files: config_error. An unknown workspace ID fails not_found.

Returns JSON [{ kind, id, status }] in lock kind and ID order. Changes and conflicts exit 0. [] means no matching differences. Comments and formatting do not count.

local_added, local_modified, local_deleted, remote_modified and remote_deleted name the changed side. conflict means divergent changes. converged and converged_deleted mean both sides agree but the lock is stale. remote_renamed adds newId, local and occupied. Unlocked files matching HA are untracked_match; differing ones are takeover.

Status does not validate writes. Preview with hactl sync pull --dry-run or hactl sync push --dry-run. A remote-only change can block push.`
    })
  },
  parameters: {
    flags: { all: { kind: 'boolean', optional: true, brief: 'Include clean items' } },
    positional: optionalTarget
  },
  async func(this: HactlContext, flags, kind, id) {
    if (kind && syncKind(kind).singleton) targetId(syncKind(kind), id);
    printJson(this, await syncStatus(this, kind, id, flags.all));
  }
});

const forgetCommand = buildCommand<
  { dryRun?: boolean; force?: boolean },
  [SyncKind, string?],
  HactlContext
>({
  docs: {
    brief: 'Stop managing one item without changing HA',
    fullDescription: page({
      notice: 'Offline. Removes the local file or tree and lock entry, never the HA item.',
      examples: [
        'hactl sync forget automation evening --dry-run',
        'hactl sync forget automation evening'
      ],
      details: `Use a tracked ID from hactl-lock.json in the current directory. To keep a copy, move it outside managed folders first, then forget before pushing. Comments, formatting and ignored component files can be lost even without --force.

Prints JSON { kind, id, path, removeLocal, dryRun }. A missing path only drops the lock entry. No lock or unsafe input: config_error. Untracked ID: not_found. Local edits: conflict. No token or SSH required.`
    })
  },
  parameters: {
    flags: {
      dryRun: preview,
      force: { kind: 'boolean', optional: true, brief: 'Discard local content edits' }
    },
    positional: { kind: 'tuple', parameters: [kindArg, { ...idArg, optional: true }] }
  },
  async func(this: HactlContext, flags, kind, id) {
    printJson(this, await forget(this.cwd, kind, targetId(syncKind(kind), id), flags));
  }
});

const pullCommand = buildCommand<
  { force?: boolean; dryRun?: boolean },
  [SyncKind?, string?],
  HactlContext
>({
  docs: {
    brief: 'Write live items into the workspace and lock them',
    fullDescription: page({
      notice: 'Pull changes only this machine. Review exported files before committing them.',
      examples: ['hactl sync pull automation evening --dry-run', 'hactl sync pull'],
      details: `See hactl sync pull <kind> --help for the ID, path and push rules.

Preview returns [{ kind, id, action }]: create, replace, remove, rename (newId), header, lock, skip (reason: local_edits or occupied), or noop. Targeted previews fail on conflicts just like execution.

One item: export the stored form, update hactl-lock.json and print { kind, id, path }. Items without a readable file form fail as in get. An entity needs a registry entry or fails with not_found.

All tracked items: print { pulled, removed, renamed, skipped }. Items removed in HA lose their local files and lock entries unless edited. Entity renames move both and report from. Local edits cause a skip (conflict for targeted pull). Move edited items outside the workspace and retry, or use --force to discard edits. An occupied rename destination must be resolved separately, even with --force.

Matching files keep formatting and comments. A generated first line starting with # hactl: is reserved and may be updated, added or removed for devices. New YAML quotes ambiguous strings for YAML 1.1 and 1.2.

${sensitive}

For workspace paths and prerequisites see hactl sync --help.`
    })
  },
  parameters: {
    flags: {
      dryRun: preview,
      force: {
        kind: 'boolean',
        optional: true,
        brief: 'Overwrite files with local edits instead of skipping or failing'
      }
    },
    positional: optionalTarget
  },
  async func(this: HactlContext, flags, kind, id) {
    printJson(
      this,
      await syncPull(
        this,
        kind !== undefined ? { kind, id: targetId(syncKind(kind), id) } : undefined,
        flags.force === true,
        flags.dryRun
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
    fullDescription: page({
      notice:
        'Writes to Home Assistant. Missing files can cause deletions. Changes before a failure can persist.',
      examples: ['hactl sync push --dry-run', 'hactl sync push'],
      details: `Preview: a JSON array of non-noops with kind, id, operation, diff, issues and validation "errors" where applicable. conflict marks stale items and takeovers even with --force; pending marks an entity to recheck. No HA, workspace or lock writes. An empty array can still mean a lock-only change.

${ownership}

Registry files describe the entire record: omitted fields are cleared. Rename entities in HA or with hactl apply entity, not entityId in a file. Sync never creates or deletes devices or entities. Missing locked files fail with config_error. Missing live records fail with not_found or conflict when locked. An earlier create can register a pending entity; if still absent at write time it fails.

Preflight parses every file, validates automations and scripts and checks references against planned creates and deletes. Invalid configs block writes. --allow-unknown-refs bypasses only missing references.

Changes or deletions in HA since the lock cause conflict unless edits match. Back up edits outside the workspace. Pull and review git diff before merging. --force accepts all known content conflicts in this batch, not late changes, failed checks or entity renames. Run hactl sync pull to move renamed entities.

Write order: ${syncWriteOrder.map((name) => syncKind(name).plural).join(', ')}. Deletes run in reverse. Each verified operation updates hactl-lock.json. If HA assigns a different ID, rename the file and update references. Failures identify the item and completed count. Verify uncertain outcomes in HA and run hactl sync status before retrying. Fresh checks reduce races but cannot guarantee atomic HA writes.

Result: { operations: [{ kind, id, operation }], restartRequired }. No reload, YAML check or restart. No-ops only refresh the lock.

${sensitive}

For workspace paths and prerequisites see hactl sync --help.`
    })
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
        brief: 'Accept known conflicts and takeovers across the entire batch'
      }
    },
    positional: { kind: 'tuple', parameters: [] }
  },
  async func(this: HactlContext, flags) {
    printJson(this, await syncPush(this, flags));
  }
});

export const syncRoutes = buildRouteMap({
  routes: { status: statusCommand, pull: pullCommand, push: pushCommand, forget: forgetCommand },
  docs: {
    brief: 'Keep workspace files and Home Assistant items in sync',
    fullDescription: page({
      examples: [
        'hactl sync status',
        'hactl sync pull automation evening --dry-run',
        'hactl sync push --dry-run',
        'hactl sync push'
      ],
      details: `Status compares files and lock entries, not every HA item. Preview local changes and skipped edits with hactl sync pull --dry-run. Push writes to HA. Previews reserve nothing.

Only one writer per workspace. If interrupted, confirm the writer stopped before removing a stale .hactl-sync.guard. Inspect partial changes, run hactl sync status and preview again. Verify uncertain writes in HA before retrying.

Sync never invokes Git or restarts HA.

${ownership}

${lock}

Pull skips local edits, or reports conflict for a targeted pull. Push refuses conflicting remote edits. Move edited items outside the workspace, run hactl sync pull and review git diff. --force can overwrite changes; it cannot push through an entity rename.

${sensitive}

${layout}`
    })
  }
});
