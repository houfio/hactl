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
  targetIds,
  type SyncKind
} from '../kinds/index.ts';
import { forget } from '../sync/forget.ts';
import { syncPull } from '../sync/pull.ts';
import { syncPush } from '../sync/push.ts';
import type { Selection } from '../sync/selection.ts';
import { syncStatus } from '../sync/status.ts';
import { itemPath } from '../sync/workspace.ts';

const kindNames = joinOr(syncKinds);
const singletons = syncKinds.filter((name) => syncKind(name).singleton).join(', ');
const kindHelp = `Kind: ${kindNames}. No ID for ${singletons}.`;

const parseKind = (input: string): SyncKind => {
  if (!isSyncKind(input)) {
    throw new UsageError(`<kind> must be ${kindNames}, not "${input}"`);
  }
  return input;
};

/** Each named ID once. A singleton always names its one item. */
const selection = (kind: SyncKind | undefined, ids: readonly string[]): Selection =>
  kind === undefined
    ? {}
    : { kind, ids: syncKind(kind).singleton ? targetIds(syncKind(kind), ids) : [...new Set(ids)] };

const layoutItems = syncKinds.map((name) => {
  const kind = syncKind(name);
  const item = itemPath(name, kind.sync.item ?? '<id>');
  return kind.write.input.type === 'dir' ? `\`${item}/\` (mirrored exactly)` : `\`${item}\``;
});

const model = `Sync compares each file and its item in HA with the last synced version, which hactl-lock.json records:

  Your file   In HA       pull                 push
  changed     unchanged   leaves your file     sends it
  unchanged   changed     fetches it           skips it
  changed     changed     leaves your file     refuses: conflict

If both changed to the same content, only the lock is updated. A deleted file counts as a change: push deletes the item in HA, except for entities, devices and Energy, which cannot be deleted. A file without a lock entry is adopted if it matches HA and is a conflict if it differs.`;
const rows = `local and remote say what changed since the last sync, in the workspace and in HA: added (no lock entry), modified or deleted. remote is renamed, with newId, for an entity renamed in HA. same: true means both ended up equal.`;
const targets = `Without a kind it covers the whole workspace. A kind alone covers its tracked items and files. IDs select exactly those items.`;
const sensitive = `Storage configs cannot use !secret. Files may contain credentials such as webhook IDs. Commit .hactl.json, which names the workspace's context.`;
const layout = `Files in the workspace: ${joinAnd(layoutItems)}. See hactl apply <kind> --help for each input. Components and packages need SSH. Components mirror exactly; packages track source bytes, not runtime entities. Stored configs need an admin token.`;
const workspace = `By default sync uses the current directory. To run from anywhere in a project, put {"workspace":"ha"} in its .hactl.json. Only the nearest file applies. Paths start at that file's directory: "." selects it; omitting workspace keeps the caller's directory. Use / between folders. No absolute paths, .., home shortcuts or symlinks.

A workspace belongs to one context, as against another instance every item would look deleted. The first pull writes the context it used as "context" in the .hactl.json that applies, or in a new one in the workspace. Sync and check --workspace then refuse any other context, including one from HACTL_CONTEXT, also with --force. Without a named context they refuse too: choose one with hactl context use <name> --project. For another instance, use a separate workspace. If you renamed the context, edit "context" in .hactl.json.

Start with hactl sync pull <kind> <id>... (preview with --dry-run). Only a targeted pull creates missing directories; previews write nothing. Move existing managed files and hactl-lock.json together before switching. Check hactl sync status --all and preview push. Sync never searches for another lock.

Paths in sync messages are relative to the workspace. For scripts/evening.yaml in workspace ha, use --file ha/scripts/evening.yaml from the project root. Explicit --file and --dir paths stay relative to the caller.`;
const lock = `hactl-lock.json (version 1) maps kind and ID under items to the last pulled or pushed hash (sha256 of file form). Entities also record the internal registry id to follow renames. Without a lock, pull without IDs and push without files fail with config_error.`;

const devices = `Device files are named after the device ID, which belongs to one HA instance. They do not apply to another instance, and an integration that is removed and added again can give its devices new IDs. While a locked device is gone, push skips its file, or fails with conflict if you edited it. A plain hactl sync pull removes the file unless you edited it, so copy settings you want to keep first.`;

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
        details: `${model}

--force takes one side for everything selected: pull --force replaces your edits, push --force makes HA match the files, including items you did not change. It cannot push through an entity rename. To keep an edit, move the file outside the workspace, pull and merge it back.

Status, pull and push take [kind] [ids...]. Pull, push and forget print the same rows for --dry-run and for the real run: { kind, id, operation } with local and remote. Status prints only what changed. To find items that are not tracked yet, use hactl sync status --unmanaged.

Only one writer per workspace. After an interruption, run hactl sync status and preview again: finished items are locked and the rest can be repeated. The next writer clears the .hactl-sync.guard of a stopped one, except from another machine. Confirm that one stopped before removing it. Previews reserve nothing. Verify uncertain writes in HA before retrying.

Sync never invokes Git or restarts HA. To stop managing an item, use hactl sync forget <kind> <id>.

${workspace}

${lock}

${devices}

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
        examples: [
          'hactl sync status',
          'hactl sync status automation evening --all',
          'hactl sync status --unmanaged'
        ],
        details: `${targets} Use an admin token for stored configs. An ID without a file or lock entry fails not_found. Without --unmanaged, no lock and no files: config_error.

Prints JSON [{ kind, id, local, remote }] in lock kind and ID order, only for items that changed. ${rows} Only local: push sends it. Only remote: pull fetches it. Both: a conflict, unless same. occupied: true means a renamed entity's new ID already has a file or lock entry. Changes and conflicts exit 0. --all adds unchanged items without these fields.

Comments and formatting count for packages and mirrored files, not for ordinary YAML documents.

remote is unknown, with reason "ssh_not_configured", for components and packages when the context has no SSH target. Selecting such a kind explicitly fails instead.

--unmanaged lists live pull candidates with remote "added" outside both files and lock, even in an empty existing directory. No ownership changes. Excludes YAML-only editor entries and renamed tracked entities. By default checks API-backed kinds only. Select package or component explicitly for SSH. Accepts a kind but not an ID.

Entities and devices are listed only if a user set something that sync can manage; fields names it, for example ["area","disabled"]. Integrations can suggest a device's area, and HA does not record who chose it. Add --all for the untouched ones too, with empty fields. Other kinds have no fields and are always listed.

Preview adoption with hactl sync pull <kind> <id>... --dry-run (omit IDs for Energy).

Status does not validate writes. Preview with hactl sync pull --dry-run or hactl sync push --dry-run.`
      })
    )
    .argument('[kind]', kindHelp, parseKind)
    .argument('[ids...]', 'Item IDs')
    .option('--all', 'Include unchanged items, or untouched entities and devices with --unmanaged')
    .option('--unmanaged', 'Find live pull candidates outside the workspace and lock')
    .action(async (kind, ids, flags) => {
      if (flags.unmanaged && ids.length)
        throw new UsageError('--unmanaged cannot be combined with IDs');
      printJson(ctx, await syncStatus(ctx, selection(kind, ids), flags.all, flags.unmanaged));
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

Prints a JSON array of { kind, id, operation: "forget" }, one per item, also with --dry-run. local is modified for discarded edits and deleted when only the lock entry was left. No lock or unsafe input: config_error. Untracked ID: not_found. Local edits: conflict. No token or SSH required.`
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
    .summary('Send workspace changes to Home Assistant')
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
        details: `Sends only what changed in the workspace. Items that changed only in HA are skipped and listed, so a push can leave differences. Use --force where the files must win, for example to set up a new instance.

${targets} Selected items are planned, checked and written as one batch over one connection.

Prints a JSON array of { kind, id, operation } in write order: create, update or delete in HA, lock when only the lock entry changes, or skip. ${rows} restartRequired: true marks an item that needs a restart. Unchanged items are left out, unless they have warnings: missing references and validation errors in a file this push does not write. Warnings block nothing, but deleting what an unchanged file still uses does.

--dry-run prints the same rows with diff, issues and validation "errors" where applicable, and writes nothing. noop appears only with warnings, issues or deferred references. conflict: true marks what a run with the same options refuses. pending marks an entity file to recheck.

Registry files describe the entire record: omitted fields are cleared. Rename entities in HA or with hactl apply entity, not entityId in a file. Sync never creates or deletes devices or entities. Missing locked files fail with config_error. An edited or new file fails if HA has no such item. An earlier create can register a pending entity; if still absent at write time it fails.

Only selected changes affect reference checks. Unpushed dependencies are not deployed automatically. Unrelated files are not parsed, but workspace and lock guards still apply. Push refuses to delete something that a skipped item in HA still uses.

${impactHelp}

Only deletion rows receive impact. One scan projects selected changes as if they succeeded. Unselected consumers use their deployed versions, even when fixed locally. In contrast, hactl check --workspace --references checks the whole workspace and can miss the consequences of a targeted deletion.

Preflight validates selected automations and scripts and checks references against planned creates and deletes. Energy statistic IDs require Recorder metadata; price and capacity entities must exist or be provided by the plan. Invalid configs block writes. --allow-unknown-refs bypasses only missing references.

Reference issues use {path, target: {kind, id}}. Runtime entity IDs are not predicted. If an earlier helper or editor creation could register a missing entity in its domain, preview lists it in deferred with the same fields plus reason: "entity_registration". A script's direct action uses its editor ID, not its runtime entity. Push checks the exact entity ID against fresh HA data before processing the consumer. Even a typo in that domain can fail late with not_found. Earlier verified changes remain applied and locked. Correct the reference and retry.

Write order: ${syncWriteOrder.join(', ')}. Deletes run in reverse. Each verified operation updates hactl-lock.json. If HA assigns a different ID, rename the file and update references. Failures identify the item and completed count. Verify uncertain outcomes in HA and run hactl sync status before retrying. Fresh checks reduce races but cannot guarantee atomic HA writes.

Component and package changes require restart. No reload, YAML check or restart. Packages do not predict runtime entities. Run hactl check --strict before a separate hactl restart.

${sensitive}`,
        recovery:
          'Items changed on both sides cause conflict. Back up edits outside the workspace. Pull and review git diff before merging. --force accepts all known content conflicts in this batch, not late changes, failed checks or entity renames. Run hactl sync pull to move renamed entities.',
        related: 'For workspace paths and prerequisites see hactl sync --help.'
      })
    )
    .optionsGroup('Preview:')
    .option('--dry-run', 'Print the planned operations without writing')
    .option('--references', 'With --dry-run, inspect references surviving selected deletions')
    .optionsGroup('Write overrides:')
    .option('--allow-unknown-refs', 'Write even when a referenced id does not exist')
    .option('--force', 'Make HA match the files, also where HA changed, across the entire batch')
    .argument('[kind]', kindHelp, parseKind)
    .argument('[ids...]', 'Exact workspace IDs')
    .action(async (kind, ids, flags) => {
      if (flags.references && !flags.dryRun)
        throw new UsageError('--references requires --dry-run');
      printJson(ctx, await syncPush(ctx, flags, selection(kind, ids)));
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

Prints a JSON array of { kind, id, operation }, the same for --dry-run and the real run: create, update, delete or rename for the file, lock when only the lock entry changes, or skip. ${rows} Unchanged items are left out. Paths follow from kind and ID, see hactl sync --help.

Given IDs: create the workspace if missing, export the stored forms and update hactl-lock.json, over one connection. This starts tracking an item, and restores a deleted file. With several IDs all are checked first; if any is missing or has local edits, all refusals are named and nothing is written. Each item is then locked as it completes, so repeating an interrupted pull is safe. Preview creates nothing. Items without a readable file form fail as in get. An entity needs a registry entry or fails with not_found.

Without IDs: refresh all tracked items, or those of one kind. It never starts tracking others. Items removed in HA lose their local files and lock entries unless edited. Entity renames move both. Local edits and deleted files cause a skip. Move edited items outside the workspace and retry, or use --force to discard edits. An occupied rename destination must be resolved separately, even with --force.

To pull by filter, pass IDs from get: hactl get entity --all --device <id> | jq -r '.[].id' | xargs hactl sync pull entity

Matching files keep formatting and comments. A generated first line starting with # hactl: is reserved and may be updated, added or removed for devices. New YAML quotes ambiguous strings for YAML 1.1 and 1.2 except packages, which preserve exact source.

${sensitive}

For workspace paths and prerequisites see hactl sync --help.`
      })
    )
    .option('--dry-run', 'Print the plan without writing')
    .option('--force', 'Overwrite files with local edits instead of skipping or failing');
  async function execute(kind?: SyncKind, ids: readonly string[] = []) {
    printJson(ctx, await syncPull(ctx, selection(kind, ids), pull.opts()));
  }
  checkKindHelp(pull, 'sync pull');
  pull.action(() => execute());
  for (const kind of syncKinds) {
    const { singleton } = syncKind(kind);
    const { brief, fullDescription } = pullHelp(kind);
    const command = pull.command(kind).summary(brief).configureHelp(fullDescription);
    if (singleton) command.action(() => execute(kind));
    else
      command
        .argument('[ids...]', 'Item IDs; without any, refresh the tracked ones')
        .action((ids) => execute(kind, ids));
  }
}
