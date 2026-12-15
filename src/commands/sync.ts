import { buildCommand, buildRouteMap } from '@stricli/core';
import { type HactlContext, printJson } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { joinAnd, joinOr } from '../core/util.ts';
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

const ownership = `An unlocked file can take ownership again, overwriting an existing item. A missing locked file can delete the live item or fail for protected records. To stop managing an item, move its file or directory out of the workspace AND remove its lock entry before pushing.`;
const sensitive = `Storage configs cannot use !secret. Files may contain credentials such as webhook IDs. Check hactl ctx list before syncing. Commit .hactl.json to select a profile for the project; HACTL_CONTEXT takes precedence.`;
const layout = `Use the current directory. Files: ${joinAnd(layoutItems)}. See hactl apply <kind> --help for each input. Components need SSH and mirror exactly; stored configs need an admin token.`;
const lock = `hactl-lock.json (version 1) maps kind and ID under items to the last pulled or pushed hash (sha256 of file form). Entities also record the internal registry id to follow renames. Start with hactl sync pull <kind> <id>. Without a lock, untargeted pull and push without files fail with config_error.`;

const pullCommand = buildCommand<{ force?: boolean }, [SyncKind?, string?], HactlContext>({
  docs: {
    brief: 'Write live items into the workspace and lock them',
    fullDescription: page({
      notice: 'Pull changes only this machine. Review exported files before committing them.',
      examples: ['hactl sync pull automation evening', 'hactl sync pull'],
      details: `See hactl sync pull <kind> --help for the ID, path and push rules.

One item: export the stored form, update hactl-lock.json and print { kind, id, path }. Items without a readable file form fail as in get. An entity needs a registry entry or fails with not_found.

All tracked items: print { pulled, removed, renamed, skipped }. Items removed in HA lose their local files and lock entries unless edited. Entity renames move both and report from. Local edits cause a skip (conflict for targeted pull). Move edited items outside the workspace and retry, or use --force to discard edits. An occupied rename destination must be resolved separately, even with --force.

Matching files keep formatting and comments. A generated first line starting with # hactl: is reserved and may be updated, added or removed for devices. New YAML quotes ambiguous strings for YAML 1.1 and 1.2.

${sensitive}

For workspace paths and prerequisites see hactl sync --help.`
    })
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
    fullDescription: page({
      notice:
        'Writes to Home Assistant. Missing files can cause deletions. Changes before a failure can persist.',
      examples: ['hactl sync push --dry-run', 'hactl sync push'],
      details: `Preview: a JSON array of non-noops with kind, id, operation, diff, issues and validation "errors" where applicable. conflict marks stale items; pending marks an entity to recheck. No HA, workspace or lock writes.

${ownership}

Registry files describe the entire record: omitted fields are cleared. Rename entities in HA or with hactl apply entity, not entityId in a file. Sync never creates or deletes devices or entities. Missing locked files fail with config_error. Missing live records fail with not_found or conflict when locked. An earlier create can register a pending entity; if still absent at write time it fails.

Preflight parses every file, validates automations and scripts and checks references against planned creates and deletes. Invalid configs block writes. --allow-unknown-refs bypasses only missing references.

Changes or deletions in HA since the lock cause conflict unless edits match. Back up edits outside the workspace. Pull and review git diff before merging. --force overrides stale hashes, not entity renames: run hactl sync pull to move them.

Write order: ${syncWriteOrder.map((name) => syncKind(name).plural).join(', ')}. Deletes run in reverse. Each verified operation updates hactl-lock.json. If HA assigns a different ID, rename the file and update references. Failures identify the item and completed count; correct it and rerun.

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
    fullDescription: page({
      examples: [
        'hactl sync pull automation evening',
        'hactl sync push --dry-run',
        'hactl sync push'
      ],
      details: `Pull exports from HA. Push writes to HA. Preview before pushing.

Sync never invokes Git or restarts HA.

${ownership}

${lock}

Pull skips local edits, or reports conflict for a targeted pull. Push refuses conflicting remote edits. Move edited items outside the workspace, run hactl sync pull and review git diff. --force can overwrite changes; it cannot push through an entity rename.

${sensitive}

${layout}`
    })
  }
});
