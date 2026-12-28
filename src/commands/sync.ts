import type { Command } from '@commander-js/extra-typings';
import { pullHelp, impactHelp } from '../cli/capabilities.ts';
import { type HactlContext, printJson } from '../cli/context.ts';
import { checkKindHelp } from '../cli/flags.ts';
import { page, workflow } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { joinAnd, joinOr } from '../core/util.ts';
import {
  isSyncKind,
  syncKind,
  syncKinds,
  syncWriteOrder,
  targetId,
  targetIds,
  type SyncKind
} from '../kinds/index.ts';
import { syncPull } from '../sync/pull.ts';
import { syncPush } from '../sync/push.ts';
import { forget, syncStatus } from '../sync/status.ts';
import { checkTarget, itemPath } from '../sync/workspace.ts';

const kindNames = joinOr(syncKinds);
const singletons = syncKinds.filter((name) => syncKind(name).singleton).join(', ');
const kindHelp = `Kind: ${kindNames}. No ID for ${singletons}.`;

const parseKind = (input: string): SyncKind => {
  if (!isSyncKind(input)) {
    throw new UsageError(`<kind> must be ${kindNames}, not "${input}"`);
  }
  return input;
};

const layoutItems = syncKinds.map((name) => {
  const kind = syncKind(name);
  const item = itemPath(name, kind.sync.item ?? '<id>');
  return kind.write.input.type === 'dir' ? `\`${item}/\` (mirrored exactly)` : `\`${item}\``;
});

const ownership = `An unlocked file can take ownership without writing if it matches HA. Different content blocks the batch unless forced. A missing locked file can delete the live item or fail for protected records. To stop managing an item, use hactl sync forget <kind> <id>.`;
const sensitive = `Storage configs cannot use !secret. Files may contain credentials such as webhook IDs. Check hactl context list before syncing. Commit .hactl.json to select a profile for the project; HACTL_CONTEXT takes precedence.`;
const layout = `Files in the workspace: ${joinAnd(layoutItems)}. See hactl apply <kind> --help for each input. Components and packages need SSH. Components mirror exactly; packages track source bytes, not runtime entities. Stored configs need an admin token.`;
const workspace = `By default sync uses the current directory. To run from anywhere in a project, put {"workspace":"ha"} in its .hactl.json. Only the nearest file applies. Paths start at that file's directory: "." selects it; omitting workspace keeps the caller's directory. Use / between folders. No absolute paths, .., home shortcuts or symlinks. HACTL_CONTEXT changes the context only.

Start with hactl sync pull <kind> <id>... (preview with --dry-run). Only a targeted pull creates missing directories; previews write nothing. Move existing managed files and hactl-lock.json together before switching. Check hactl sync status --all and preview push. Sync never searches for another lock.

Forget reports workspace-relative paths. For scripts/evening.yaml in workspace ha, use --file ha/scripts/evening.yaml from the project root. Explicit --file and --dir paths stay relative to the caller.`;
const lock = `hactl-lock.json (version 1) maps kind and ID under items to the last pulled or pushed hash (sha256 of file form). Entities also record the internal registry id to follow renames. Start with hactl sync pull <kind> <id>. Without a lock, untargeted pull and push without files fail with config_error.`;

const devices = `Device files are named after the device ID, which belongs to one HA instance. They do not apply to another instance, and an integration that is removed and added again can give its devices new IDs. While a locked device is gone, push fails with conflict. A plain hactl sync pull then removes its file unless you edited it, so copy settings you want to keep first.`;

export function addSyncCommand(parent: Command, ctx: HactlContext) {
  const group = parent
    .command('sync')
    .summary('Keep workspace files and Home Assistant items in sync')
    .configureHelp(
      page({
        examples: [
          'hactl sync status',
          'hactl sync pull automation evening --dry-run',
          'hactl sync push --dry-run',
          'hactl sync push'
        ],
        details: `Status compares files and lock entries, not every HA item. Use hactl sync status --unmanaged for discovery. Preview local changes and skipped edits with hactl sync pull --dry-run. Push writes to HA. Previews reserve nothing.

Only one writer per workspace. If interrupted, confirm the writer stopped before removing a stale .hactl-sync.guard. Inspect partial changes, run hactl sync status and preview again. Verify uncertain writes in HA before retrying.

Sync never invokes Git or restarts HA.

${workspace}

${ownership}

${lock}

${devices}

Pull skips local edits, or reports conflict for a targeted pull. Push refuses conflicting remote edits. Move edited items outside the workspace, run hactl sync pull and review git diff. --force can overwrite changes; it cannot push through an entity rename.

${sensitive}

${layout}`
      })
    );
  group
    .command('status')
    .helpGroup(workflow.explore)
    .summary('Compare the workspace or discover unmanaged resources')
    .configureHelp(
      page({
        notice:
          'Read only. Compares files and locked IDs, not every HA item. Components and packages need SSH.',
        examples: ['hactl sync status', 'hactl sync status automation evening --all'],
        details: `Compare the workspace selected as in hactl sync --help. Filter by kind or by kind and ID. Use an admin token for stored configs. Without --unmanaged, no lock and no files: config_error. An unknown workspace ID fails not_found.

Returns JSON [{ kind, id, status }] in lock kind and ID order. Changes and conflicts exit 0. [] means no matching differences. Comments and formatting count for packages and mirrored files, not ordinary YAML documents.

local_added, local_modified, local_deleted, remote_modified and remote_deleted name the changed side. conflict means divergent changes. converged and converged_deleted mean both sides agree but the lock is stale. remote_renamed adds newId, local and occupied. Unlocked files matching HA are untracked_match; differing ones are takeover.

unchecked means the item was not compared: without an SSH target, components and packages are listed with reason "ssh_not_configured" while other kinds are still checked. Selecting such a kind explicitly fails instead.

--unmanaged lists live pull candidates with status "unmanaged" outside both files and lock, even in an empty existing directory. No ownership changes. Excludes YAML-only editor entries and renamed tracked entities. By default checks API-backed kinds only. Select package or component explicitly for SSH. Accepts a kind but not an ID.

Entities and devices are listed only if a user set something that sync can manage; fields names it, for example ["area","disabled"]. Integrations can suggest a device's area, and HA does not record who chose it. Add --all for the untouched ones too, with empty fields. Other kinds have no fields and are always listed.

Preview adoption with hactl sync pull <kind> <id>... --dry-run (omit IDs for Energy).

Status does not validate writes. Preview with hactl sync pull --dry-run or hactl sync push --dry-run. A remote-only change can block push.`
      })
    )
    .argument('[kind]', kindHelp, parseKind)
    .argument('[id]', 'Item ID')
    .option('--all', 'Include clean items, or untouched entities and devices with --unmanaged')
    .option('--unmanaged', 'Find live pull candidates outside the workspace and lock')
    .action(async (kind, id, flags) => {
      if (flags.unmanaged && id !== undefined)
        throw new UsageError('--unmanaged cannot be combined with an ID');
      if (kind && syncKind(kind).singleton) targetId(syncKind(kind), id);
      printJson(ctx, await syncStatus(ctx, kind, id, flags.all, flags.unmanaged));
    });
  group
    .command('forget')
    .helpGroup(workflow.local)
    .summary('Stop managing items without changing HA')
    .configureHelp(
      page({
        notice: 'Offline. Removes local files or trees and lock entries, never HA items.',
        examples: [
          'hactl sync forget automation evening --dry-run',
          'hactl sync forget automation evening',
          'hactl sync forget entity switch.pump switch.valve'
        ],
        details: `Use tracked IDs of one kind from the workspace's hactl-lock.json (see hactl sync --help). To keep a copy, move it outside managed folders first, then forget before pushing. Comments, formatting and ignored component files can be lost even without --force.

Every ID is checked before the first removal; if any is refused, all refusals are named and nothing changes.

Prints a JSON array of { kind, id, path, removeLocal, dryRun }, one per item, with workspace-relative paths. A missing path only drops the lock entry. No lock or unsafe input: config_error. Untracked ID: not_found. Local edits: conflict. No token or SSH required.`
      })
    )
    .argument('<kind>', kindHelp, parseKind)
    .argument('[ids...]', 'Item IDs')
    .option('--force', 'Discard local content edits')
    .option('--dry-run', 'Print the plan without writing')
    .action(async (kind, ids, flags) => {
      printJson(ctx, await forget(ctx.cwd, kind, targetIds(syncKind(kind), ids), flags));
    });
  group
    .command('push')
    .helpGroup(workflow.write)
    .summary('Apply the workspace or one managed item to Home Assistant')
    .configureHelp(
      page({
        notice:
          'Writes to Home Assistant. Missing files can cause deletions. Changes before a failure can persist.',
        examples: [
          'hactl sync push --dry-run',
          'hactl sync push',
          'hactl sync push automation evening --dry-run',
          'hactl sync push helper input_boolean.guest --dry-run --references',
          'hactl sync push energy --dry-run'
        ],
        details: `Preview: a JSON array with kind, id, operation, diff, issues and validation "errors" where applicable. Includes unchanged items as noop only for issues, errors or deferred references. conflict marks stale items and takeovers even with --force; pending marks an entity file to recheck. No HA, workspace or lock writes. An empty array can still mean a lock-only change.

${ownership}

Registry files describe the entire record: omitted fields are cleared. Rename entities in HA or with hactl apply entity, not entityId in a file. Sync never creates or deletes devices or entities. Missing locked files fail with config_error. Missing live records fail with not_found or conflict when locked. An earlier create can register a pending entity; if still absent at write time it fails.

Without a target, push plans every change in the workspace over one connection, so several changed items need no separate pushes. Preflight parses every file. Give one kind and ID (kind only for a singleton) to plan, write and checkpoint just that item. Only selected changes affect reference checks. Unpushed dependencies are not deployed automatically. Unrelated file edits and remote conflicts are ignored, but workspace and lock guards still apply. A missing selected locked file can delete that item.

${impactHelp}

Only deletion rows receive impact. One scan projects selected changes as if they succeeded. Unselected consumers use their deployed versions, even when fixed locally. In contrast, hactl check --workspace --references checks the whole workspace and can miss the consequences of a targeted deletion.

Preflight validates selected automations and scripts and checks references against planned creates and deletes. Energy statistic IDs require Recorder metadata; price and capacity entities must exist or be provided by the plan. Invalid configs block writes. --allow-unknown-refs bypasses only missing references.

Reference issues use {path, target: {kind, id}}. Runtime entity IDs are not predicted. If an earlier helper or editor creation could register a missing entity in its domain, preview lists it in deferred with the same fields plus reason: "entity_registration". A script's direct action uses its editor ID, not its runtime entity. Push checks the exact entity ID against fresh HA data before processing the consumer. Even a typo in that domain can fail late with not_found. Earlier verified changes remain applied and locked. Correct the reference and retry.

Write order: ${syncWriteOrder.join(', ')}. Deletes run in reverse. Each verified operation updates hactl-lock.json. If HA assigns a different ID, rename the file and update references. Failures identify the item and completed count. Verify uncertain outcomes in HA and run hactl sync status before retrying. Fresh checks reduce races but cannot guarantee atomic HA writes.

Result: { operations: [{ kind, id, operation }], restartRequired }. Component and package changes require restart. No reload, YAML check or restart. Packages do not predict runtime entities. Run hactl check --strict before a separate hactl restart. No-ops only refresh the lock.

${sensitive}`,
        recovery:
          'Changes or deletions in HA since the lock cause conflict unless edits match. Back up edits outside the workspace. Pull and review git diff before merging. --force accepts all known content conflicts in this batch, not late changes, failed checks or entity renames. Run hactl sync pull to move renamed entities.',
        related: 'For workspace paths and prerequisites see hactl sync --help.'
      })
    )
    .optionsGroup('Preview:')
    .option('--dry-run', 'Print the planned operations without writing')
    .option('--references', 'With --dry-run, inspect references surviving selected deletions')
    .optionsGroup('Write overrides:')
    .option('--allow-unknown-refs', 'Write even when a referenced id does not exist')
    .option('--force', 'Accept known conflicts and takeovers across the entire batch')
    .argument('[kind]', kindHelp, parseKind)
    .argument('[id]', 'Exact workspace ID')
    .action(async (kind, id, flags) => {
      if (flags.references && !flags.dryRun)
        throw new UsageError('--references requires --dry-run');
      const target = kind ? { kind, id: targetId(syncKind(kind), id) } : undefined;
      if (target) checkTarget(target.kind, target.id);
      printJson(ctx, await syncPush(ctx, flags, target));
    });
  const pull = group
    .command('pull')
    .helpGroup(workflow.local)
    .summary('Write live items into the workspace and lock them')
    .configureHelp(
      page({
        notice: 'Pull changes only this machine. Review exported files before committing them.',
        examples: [
          'hactl sync pull automation evening --dry-run',
          'hactl sync pull entity light.hall switch.pump',
          'hactl sync pull'
        ],
        details: `See hactl sync pull <kind> --help for the ID, path and push rules.

Preview returns [{ kind, id, action }]: create, replace, remove, rename (newId), header, lock, skip (reason: local_edits or occupied), or noop. Targeted previews fail on conflicts just like execution.

Given IDs: create the workspace if missing, export the stored forms and update hactl-lock.json, over one connection. With several IDs all are checked first; if any is missing or has local edits, all refusals are named and nothing is written. Each item is then locked as it completes, so repeating an interrupted pull is safe. Preview creates nothing. Items without a readable file form fail as in get. An entity needs a registry entry or fails with not_found.

Without IDs: refresh all tracked items. Items removed in HA lose their local files and lock entries unless edited. Entity renames move both. Local edits cause a skip (conflict for targeted pull). Move edited items outside the workspace and retry, or use --force to discard edits. An occupied rename destination must be resolved separately, even with --force.

Both print { pulled, removed, renamed, skipped } as lists of { kind, id }; renamed adds from. pulled includes items that already matched. Paths follow from kind and ID, see hactl sync --help.

To pull by filter, pass IDs from get: hactl get entity --all --device <id> | jq -r '.[].id' | xargs hactl sync pull entity

Matching files keep formatting and comments. A generated first line starting with # hactl: is reserved and may be updated, added or removed for devices. New YAML quotes ambiguous strings for YAML 1.1 and 1.2 except packages, which preserve exact source.

${sensitive}

For workspace paths and prerequisites see hactl sync --help.`
      })
    )
    .option('--dry-run', 'Print the plan without writing')
    .option('--force', 'Overwrite files with local edits instead of skipping or failing');
  async function execute(kind?: SyncKind, ids: readonly string[] = []) {
    const flags = pull.opts();
    const targets = kind && targetIds(syncKind(kind), ids).map((id) => ({ kind, id }));
    printJson(ctx, await syncPull(ctx, targets, !!flags.force, flags.dryRun));
  }
  checkKindHelp(pull, 'sync pull');
  pull.action(() => execute());
  for (const kind of syncKinds) {
    const { singleton } = syncKind(kind);
    const { brief, fullDescription } = pullHelp(kind);
    const command = pull.command(kind).summary(brief).configureHelp(fullDescription);
    if (singleton) command.action(() => execute(kind));
    else command.argument('<ids...>', 'Item IDs').action((ids) => execute(kind, ids));
  }
}
