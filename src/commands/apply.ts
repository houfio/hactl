import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../active.ts';
import {
  backupsFolder,
  comparableConfigs,
  configDiff,
  configHash,
  configKinds,
  fetchConfig,
  newBackupId,
  persistEditorConfig,
  referencesOf,
  sameConfig,
  writeBackup
} from '../config-store.ts';
import { printJson, type HactlContext } from '../context.ts';
import { baseUrl } from '../contexts.ts';
import { applyDashboardPatch, readDashboardFile, readDashboardPatch } from '../dashboard-body.ts';
import {
  assertNotRecoveryMode,
  dashboardReferencesOf,
  findDashboard,
  listDashboards,
  readDashboardBody,
  saveDashboardBody,
  type DashboardReadResult
} from '../dashboards.ts';
import { ConflictError, HaError, NotFoundError, UsageError } from '../errors.ts';
import { withHa } from '../ha.ts';
import { hasRedactionPlaceholder, redactData } from '../redact.ts';
import { compact } from '../resources.ts';
import type { Secret } from '../secret.ts';
import type { HaSession } from '../ws.ts';
import { liveReferences, rejectYamlCollision, unknownRefs } from './config-refs.ts';
import { readJsonInput } from './json-input.ts';

interface ApplyFlags {
  readonly file?: string;
  readonly patch?: string;
  readonly delete?: boolean;
  readonly dryRun?: boolean;
  readonly ifHash?: string;
  readonly ifAbsent?: boolean;
  readonly allowUnknownRefs?: boolean;
}

const applyKinds = [...configKinds, 'dashboard'] as const;
type ApplyKind = (typeof applyKinds)[number];

const sha256Pattern = /^[a-f0-9]{64}$/i;

const parseKind = (input: string): ApplyKind => {
  if (!(applyKinds as readonly string[]).includes(input)) {
    throw new UsageError(`<kind> must be ${applyKinds.join(', ')} — not "${input}"`);
  }
  return input as ApplyKind;
};

async function readConfigInput(context: HactlContext, file: string): Promise<unknown> {
  const { data: body, source } = await readJsonInput(context, file, 'YAML is not accepted');
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new UsageError(
      `${source} must contain a JSON object, the kind HA stores for this config`
    );
  }
  if (hasRedactionPlaceholder(body)) {
    throw new UsageError(
      `${source} contains a "REDACTED" placeholder; replace redacted values before applying`
    );
  }
  return body;
}

async function applyDashboard(
  context: HactlContext,
  flags: ApplyFlags,
  urlPath: string
): Promise<void> {
  if (flags.delete === true) {
    throw new UsageError('hactl apply dashboard does not support --delete');
  }
  if ((flags.file !== undefined) === (flags.patch !== undefined)) {
    throw new UsageError(
      'hactl apply dashboard requires exactly one of --file <path|-> or --patch <path|->'
    );
  }
  if (flags.ifHash !== undefined && flags.ifAbsent === true) {
    throw new UsageError('--if-hash and --if-absent cannot be combined');
  }
  if (flags.ifHash !== undefined && !sha256Pattern.test(flags.ifHash)) {
    throw new UsageError('--if-hash must be a 64-digit hexadecimal SHA-256 hash');
  }
  if (flags.dryRun !== true && flags.ifHash === undefined && flags.ifAbsent !== true) {
    throw new UsageError(
      'hactl apply dashboard requires --if-hash <sha256> or --if-absent (or use --dry-run to preview)'
    );
  }
  const parsedFile =
    flags.file === undefined ? undefined : await readDashboardFile(context, flags.file);
  const parsedPatch =
    flags.patch === undefined ? undefined : await readDashboardPatch(context, flags.patch);
  const active = await resolveActiveContext(context);
  const reviewHint = `Review the dashboard with \`hactl get dashboards ${urlPath}\` before retrying.`;
  const checkGuard = (live: DashboardReadResult): void => {
    if (flags.ifHash !== undefined) {
      if (live.absent) {
        throw new ConflictError(
          `dashboard "${urlPath}" has no saved body, so --if-hash cannot match`,
          'Pass --if-absent with --file to save the first body.'
        );
      }
      if (live.hash !== flags.ifHash.toLowerCase()) {
        throw new ConflictError(
          `dashboard "${urlPath}" changed since the --if-hash hash was read`,
          reviewHint
        );
      }
    }
    if (flags.ifAbsent === true && !live.absent) {
      throw new ConflictError(
        `dashboard "${urlPath}" already has a saved body, so --if-absent cannot match`,
        reviewHint
      );
    }
  };
  const inspect = async (session: HaSession, token: Secret, recheck: boolean) => {
    const dashboard = recheck
      ? (await listDashboards(session, token)).find((item) => item.id === urlPath)
      : await findDashboard(session, token, urlPath);
    if (dashboard === undefined) {
      throw new ConflictError(
        `dashboard "${urlPath}" is no longer in the dashboard list`,
        reviewHint
      );
    }
    await assertNotRecoveryMode(session, token);
    if (dashboard.mode !== 'storage') {
      throw new ConflictError(
        `dashboard "${urlPath}" is in YAML mode and cannot be edited with hactl apply`
      );
    }
    const live = await readDashboardBody(session, token, dashboard, false);
    return { dashboard, live };
  };
  await withHa(
    context,
    async ({ session, token }) => {
      const { dashboard, live } = await inspect(session, token, false);
      checkGuard(live);
      let desired: Record<string, unknown>;
      if (parsedFile !== undefined) {
        desired = parsedFile;
      } else {
        if (live.absent) {
          throw new ConflictError(
            `dashboard "${urlPath}" has no saved body to patch`,
            'Pass --file with --if-absent to save its first body.'
          );
        }
        if (typeof live.body === 'string') {
          throw new ConflictError(
            `dashboard "${urlPath}" has a string body and cannot be patched`,
            'Replace it with --file and --if-hash instead.'
          );
        }
        desired = applyDashboardPatch(live.body, parsedPatch!);
      }
      const desiredHash = configHash(desired);
      const issues = unknownRefs(
        dashboardReferencesOf(desired),
        await liveReferences(session, token)
      );
      if (flags.dryRun !== true && issues.length > 0 && flags.allowUnknownRefs !== true) {
        const ref = issues[0]!;
        throw new NotFoundError(
          `${ref.kind} "${ref.id}" referenced at ${ref.path} does not exist`,
          'Pass --allow-unknown-refs to write the config anyway.'
        );
      }
      const operation = live.absent
        ? 'create'
        : typeof live.body !== 'string' && live.hash === desiredHash
          ? 'noop'
          : 'update';
      if (flags.dryRun === true) {
        printJson(
          context,
          redactData(
            compact({
              operation,
              kind: 'dashboard',
              id: urlPath,
              currentHash: live.absent ? undefined : live.hash,
              bodyAbsent: live.absent ? true : undefined,
              nextHash: desiredHash,
              diff: configDiff(live.absent ? {} : live.body, desired, token),
              issues: issues.map((issue) =>
                compact({ path: issue.path, kind: issue.kind, reference: issue.id })
              )
            }),
            token
          )
        );
        return;
      }
      if (operation === 'noop') {
        printJson(
          context,
          compact({
            operation,
            kind: 'dashboard',
            id: urlPath,
            hash: live.absent ? desiredHash : live.hash,
            verified: true
          })
        );
        return;
      }
      const latest = (await inspect(session, token, true)).live;
      checkGuard(latest);
      let backupId: string | undefined;
      if (!latest.absent) {
        if (JSON.stringify(latest.body).includes(token.reveal())) {
          throw new HaError(
            `the stored dashboard "${urlPath}" contains the active token, so no backup was written`,
            'Remove the token from the dashboard before applying.'
          );
        }
        backupId = newBackupId(context.now());
        await writeBackup(backupsFolder(context), {
          backupId,
          context: active.context.name,
          url: baseUrl(active.context),
          kind: 'dashboard',
          id: urlPath,
          createdAt: context.now().toISOString(),
          config: latest.body
        });
      }
      const rollbackHint =
        backupId === undefined
          ? undefined
          : `Preview the restore with \`hactl rollback ${backupId} --dry-run\`.`;
      await saveDashboardBody(session, active, urlPath, desired);
      const saved = await readDashboardBody(session, token, dashboard, false);
      if (saved.absent || saved.hash !== desiredHash) {
        throw new HaError(
          `the saved dashboard "${urlPath}" does not match what was sent`,
          rollbackHint
        );
      }
      printJson(
        context,
        compact({
          operation,
          kind: 'dashboard',
          id: urlPath,
          hash: saved.hash,
          backupId,
          verified: true
        })
      );
    },
    active
  );
}

export const applyCommand = buildCommand<ApplyFlags, [string, string], HactlContext>({
  docs: {
    brief: 'Create, update or delete an editor-managed config, or edit a storage dashboard',
    fullDescription: `Create, update or delete an editor-managed config, or edit a storage dashboard

Supports editor-managed \`automation\`, \`script\` and \`scene\` configs (via HA's
editor config API) and named storage-mode \`dashboard\` bodies (via Lovelace
WebSocket commands). Both write paths need an admin token; an authorization refusal
fails with ha_error.

For \`automation\`, \`script\` and \`scene\`: cannot edit YAML-defined configs
(\`hactl check\` validates YAML without applying it). When creating a config, apply
checks live entities for the same config ID and fails with conflict if one already
exists without an editor config. --delete on a missing editor config fails with
not_found. --file <path|-> gives the config as JSON — a single object of the kind
HA stores, e.g. {"trigger": ..., "action": ...} for an automation; - reads standard
input. Anything but a JSON object, or an object holding a REDACTED placeholder, is a
usage_error before connecting; YAML is not accepted.
--delete (instead of --file) removes the config. One of the two is required.

For \`dashboard\`: <id> is the exact URL path from \`hactl get dashboards\`. Unlisted
paths fail with not_found; the default dashboard is excluded and never targeted.
YAML-mode dashboards are read-only and fail with conflict. In Home Assistant's
recovery mode, dashboard reads and writes fail with ha_error because HA hides stored
bodies there. --delete is refused with usage_error. Pass exactly one of:
  --file <path|->   one YAML 1.2 mapping of JSON-compatible values (or - for stdin)
  --patch <path|->  one RFC 6902 JSON Patch array applied in memory to the live object
Duplicate keys, custom tags (such as !include or !secret), non-JSON values, alias
bombs, oversized or deeply nested inputs, invalid patch operations, non-mapping
results and REDACTED placeholders fail with usage_error before connecting or saving.
A stored string body cannot be patched; replace it with --file and --if-hash.

For --file and --patch, apply checks literal entity_id, device_id, area_id, floor_id,
label_id and action/service references in the complete desired body against live
states, registries and services. It skips Jinja templates and the entity keywords
all and none. Outside --dry-run, the first unknown reference fails with not_found
unless you pass --allow-unknown-refs.

Preconditions:
- For automation, script and scene: optional --if-hash <sha256> from \`hactl get <kind>s <id>\`
  or a previous apply. A different hash or missing config fails with conflict without
  writing, except --delete on a missing config fails with not_found first.
- For dashboard: outside --dry-run, exactly one of --if-hash <sha256> or --if-absent
  (only for a confirmed missing storage body) is required. Immediately before saving,
  apply rechecks dashboard mode, recovery mode and live state, failing with conflict
  on a mismatch.
Checks are client-side and cannot prevent writes racing after the check.

Before replacing or deleting an existing config or dashboard body, apply writes its
raw, unredacted contents as private recovery data in the hactl state folder
(~/.local/state/hactl/backups/<backupId>.json, or under $XDG_STATE_HOME/hactl/backups).
State folders use mode 0700 and backup files are written atomically with mode 0600
(subject to the umask) and are never pruned. A first save to a dashboard with no
existing body writes no backup. If a backup would contain the active token, apply
fails with ha_error without writing the backup or changing HA. Backups may contain
other secrets.

After a write, the config or dashboard body is read back to verify it matches the
input. After a delete, apply checks the config is gone. For automations, scripts
and scenes, comparisons ignore key order and the top-level "id", and allow an
automation's trigger, condition and action to be renamed to triggers, conditions
and actions. For dashboards, canonical JSON (sorted keys, preserved sequence order,
unknown card keys kept) is compared; read-back verifies persistence, not that the
Home Assistant frontend renders the body. A verification mismatch fails with
ha_error after the write, with a rollback hint if a backup exists.

--dry-run writes nothing and still checks --if-hash (and --if-absent for dashboards).
It prints redacted JSON {operation, kind, id, currentHash, bodyAbsent, nextHash,
diff, issues}. "currentHash" is omitted when absent; "bodyAbsent": true appears for
a dashboard confirmed to have no saved body; "nextHash" hashes the desired body and
is omitted for a delete. "diff" lists {path, before, after} with an absent side
omitted; "issues" lists unknown references as {path, kind, reference}. Empty lists
are []. Recognizable secrets and the active token are replaced with REDACTED; review
the output before sharing it.

Success prints JSON {operation, kind, id, hash, backupId, verified: true}.
"operation" is create, update, delete or noop. "hash" is the read-back hash, the
existing hash for noop, or omitted for delete.
"backupId" appears only for update or delete. Except for a dry run or noop, this
changes the instance.

Replace the example IDs with ones from your instance.

  hactl apply automation evening_lights --file automation.json
  hactl apply script nightly_cleanup --file - < script.json
  hactl apply scene movie_night --delete
  hactl apply automation evening_lights --file automation.json --dry-run
  hactl apply dashboard energy-overview --file dashboard.yaml --dry-run
  hactl apply dashboard energy-overview --patch patch.json --if-hash <sha256>
  hactl apply dashboard energy-overview --file dashboard.yaml --if-absent`
  },
  parameters: {
    flags: {
      file: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief:
          'Config as JSON (automation/script/scene) or YAML 1.2 mapping (dashboard), or - for stdin',
        placeholder: 'path'
      },
      patch: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'RFC 6902 JSON Patch array for a dashboard body, or - for stdin',
        placeholder: 'path'
      },
      delete: {
        kind: 'boolean',
        optional: true,
        brief: 'Delete the config instead of writing one (not supported for dashboard)'
      },
      dryRun: {
        kind: 'boolean',
        optional: true,
        brief: 'Print the operation, hashes, diff and unknown references without writing'
      },
      ifHash: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Fail conflict unless the stored config or dashboard body still has this hash',
        placeholder: 'sha256'
      },
      ifAbsent: {
        kind: 'boolean',
        optional: true,
        brief: 'Dashboard only: fail conflict unless the storage dashboard has no saved body'
      },
      allowUnknownRefs: {
        kind: 'boolean',
        optional: true,
        brief: 'Write even when the config contains unknown references'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'Kind: automation, script, scene or dashboard',
          placeholder: 'kind',
          parse: String
        },
        {
          brief: 'Config ID or dashboard URL path',
          placeholder: 'id',
          parse: String
        }
      ]
    }
  },
  async func(this: HactlContext, flags, kindInput, id) {
    const kind = parseKind(kindInput);
    if (kind === 'dashboard') {
      await applyDashboard(this, flags, id);
      return;
    }
    if (flags.patch !== undefined) {
      throw new UsageError('--patch is only supported for dashboard');
    }
    if (flags.ifAbsent === true) {
      throw new UsageError('--if-absent is only supported for dashboard');
    }
    const deleting = flags.delete === true;
    if (flags.file === undefined && !deleting) {
      throw new UsageError('hactl apply needs --file <path|-> to write, or --delete');
    }
    if (flags.file !== undefined && deleting) {
      throw new UsageError('--file and --delete cannot be combined');
    }
    const body = flags.file === undefined ? undefined : await readConfigInput(this, flags.file);
    const active = await resolveActiveContext(this);
    const { token } = active;
    const current = await fetchConfig(this.fetch, active, kind, id);
    if (deleting && current === null) {
      throw new NotFoundError(`${kind} "${id}" does not exist`);
    }
    if (flags.ifHash !== undefined && (current === null || configHash(current) !== flags.ifHash)) {
      throw new ConflictError(
        current === null
          ? `${kind} "${id}" does not exist, so --if-hash cannot match`
          : `${kind} "${id}" changed since the --if-hash hash was read`,
        current === null
          ? 'Check the config ID, or omit --if-hash if you intend to create a config.'
          : `Review the current config and hash with \`hactl get ${kind}s ${id}\` before retrying.`
      );
    }
    let issues: readonly { path: string; kind: string; id: string }[] = [];
    if (body !== undefined) {
      await withHa(
        this,
        async ({ session }) => {
          if (current === null) {
            await rejectYamlCollision(session, token, kind, id);
          }
          issues = unknownRefs(referencesOf(body), await liveReferences(session, token));
        },
        active
      );
      if (flags.dryRun !== true && issues.length > 0 && flags.allowUnknownRefs !== true) {
        const ref = issues[0]!;
        throw new NotFoundError(
          `${ref.kind} "${ref.id}" referenced at ${ref.path} does not exist`,
          'Pass --allow-unknown-refs to write the config anyway.'
        );
      }
    }
    const operation = deleting
      ? 'delete'
      : current === null
        ? 'create'
        : sameConfig(kind, current, body)
          ? 'noop'
          : 'update';
    if (flags.dryRun === true) {
      printJson(
        this,
        redactData(
          compact({
            operation,
            kind,
            id,
            currentHash: current === null ? undefined : configHash(current),
            nextHash: body === undefined ? undefined : configHash(body),
            diff: configDiff(...comparableConfigs(kind, current ?? {}, deleting ? {} : body)),
            issues: issues.map((issue) =>
              compact({ path: issue.path, kind: issue.kind, reference: issue.id })
            )
          }),
          token
        )
      );
      return;
    }
    if (operation === 'noop') {
      printJson(this, compact({ operation, kind, id, hash: configHash(current), verified: true }));
      return;
    }
    let backupId: string | undefined;
    if (current !== null) {
      if (JSON.stringify(current).includes(token.reveal())) {
        throw new HaError(
          `the stored ${kind} "${id}" contains the active token, so no backup was written`,
          'Remove the token from the config before applying.'
        );
      }
      backupId = newBackupId(this.now());
      await writeBackup(backupsFolder(this), {
        backupId,
        context: active.context.name,
        url: baseUrl(active.context),
        kind,
        id,
        createdAt: this.now().toISOString(),
        config: current
      });
    }
    const rollbackHint =
      backupId === undefined
        ? undefined
        : `Preview the restore with \`hactl rollback ${backupId} --dry-run\`.`;
    const saved = await persistEditorConfig(
      this.fetch,
      active,
      kind,
      id,
      deleting ? { delete: true } : { body },
      () => fetchConfig(this.fetch, active, kind, id)
    );
    let hash: string | undefined;
    if (deleting) {
      if (saved !== null) {
        throw new HaError(`${kind} "${id}" still exists after the delete`, rollbackHint);
      }
    } else {
      if (saved === null || !sameConfig(kind, saved, body)) {
        throw new HaError(`the saved ${kind} "${id}" does not match what was sent`, rollbackHint);
      }
      hash = configHash(saved);
    }
    printJson(this, compact({ operation, kind, id, hash, backupId, verified: true }));
  }
});
