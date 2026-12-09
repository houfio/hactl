import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../active.ts';
import {
  backUp,
  comparableConfigs,
  configDiff,
  configHash,
  configKinds,
  fetchConfig,
  persistEditorConfig,
  referencesOf,
  referencesOfDashboard,
  rollbackHint,
  sameConfig,
  type Reference
} from '../config-store.ts';
import { printJson, type HactlContext } from '../context.ts';
import { applyDashboardPatch, readDashboardFile, readDashboardPatch } from '../dashboard-body.ts';
import { dashboardAdapter, type DashboardData, type DashboardMeta } from '../dashboards.ts';
import { ConflictError, HaError, NotFoundError, UsageError } from '../errors.ts';
import { withHa } from '../ha.ts';
import { helperAdapter, normalizeHelper, parseHelperId } from '../helpers.ts';
import { hasRedactionPlaceholder, redactData } from '../redact.ts';
import { compact } from '../resources.ts';
import type { Secret } from '../secret.ts';
import { applyStorage } from '../storage-items.ts';
import { isObject } from '../util.ts';
import { liveReferences, rejectYamlCollision, unknownRefs } from './config-refs.ts';
import { checkLiveGuard, issueList, parseHash, requireKnownRefs } from './guard.ts';
import { readJsonInput } from './json-input.ts';

interface ApplyFlags {
  readonly file?: string;
  readonly patch?: string;
  readonly delete?: boolean;
  readonly dryRun?: boolean;
  readonly ifHash?: string;
  readonly ifAbsent?: boolean;
  readonly allowUnknownRefs?: boolean;
  readonly title?: string;
  readonly icon?: string;
  readonly clearIcon?: boolean;
  readonly sidebar?: boolean;
  readonly requireAdmin?: boolean;
}

const applyKinds = [...configKinds, 'dashboard', 'helper'] as const;
type ApplyKind = (typeof applyKinds)[number];

const parseKind = (input: string): ApplyKind => {
  if (!(applyKinds as readonly string[]).includes(input)) {
    throw new UsageError(`<kind> must be ${applyKinds.join(', ')}, not "${input}"`);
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
      `${source} contains a "REDACTED" placeholder. Replace redacted values before applying`
    );
  }
  return body;
}

/** No backup is written when it would embed the token; the live target stays untouched. */
const refuseTokenBackup = (
  name: string,
  noun: 'config' | 'dashboard',
  body: unknown,
  token: Secret
): void => {
  if (JSON.stringify(body).includes(token.reveal())) {
    throw new HaError(
      `the stored ${name} contains the active token, so no backup was written`,
      `Remove the token from the ${noun} before applying.`
    );
  }
};

const hasMetaFlag = (flags: ApplyFlags): boolean =>
  flags.title !== undefined ||
  flags.icon !== undefined ||
  flags.clearIcon === true ||
  flags.sidebar !== undefined ||
  flags.requireAdmin !== undefined;

const dashboardFlags = (flags: ApplyFlags): string[] =>
  (
    [
      ['patch', flags.patch],
      ['if-absent', flags.ifAbsent === true ? true : undefined],
      ['title', flags.title],
      ['icon', flags.icon],
      ['clear-icon', flags.clearIcon === true ? true : undefined],
      ['sidebar', flags.sidebar],
      ['require-admin', flags.requireAdmin]
    ] as const
  )
    .filter(([, value]) => value !== undefined)
    .map(([name]) => `--${name}`);

async function applyDashboard(
  context: HactlContext,
  flags: ApplyFlags,
  urlPath: string
): Promise<void> {
  if (flags.delete === true) {
    const extra = [...(flags.file !== undefined ? ['--file'] : []), ...dashboardFlags(flags)];
    if (extra.length > 0) {
      throw new UsageError(`--delete cannot be combined with ${extra.join(', ')}`);
    }
  }
  if (flags.icon !== undefined && flags.clearIcon === true) {
    throw new UsageError('--icon and --clear-icon cannot be combined');
  }
  if (flags.file !== undefined && flags.patch !== undefined) {
    throw new UsageError('--file and --patch cannot be combined');
  }
  if (flags.ifHash !== undefined && flags.ifAbsent === true) {
    throw new UsageError('--if-hash and --if-absent cannot be combined');
  }
  if (flags.delete !== true) {
    if (flags.ifAbsent === true) {
      if (flags.title === undefined || flags.title === '') {
        throw new UsageError('creating a dashboard requires --title');
      }
      if (!urlPath.includes('-')) {
        throw new UsageError(`dashboard URL path "${urlPath}" must contain a hyphen`);
      }
      if (flags.patch !== undefined) {
        throw new UsageError('--patch needs an existing body; it cannot create a dashboard');
      }
    } else if (flags.file === undefined && flags.patch === undefined && !hasMetaFlag(flags)) {
      throw new UsageError(
        'nothing to change: pass --file or --patch for a body, a metadata flag, or --delete'
      );
    }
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
  await applyStorage(
    context,
    active,
    flags,
    dashboardAdapter,
    urlPath,
    async (read, session, token) => {
      const live = read.item?.data as DashboardData | undefined;
      const meta: DashboardMeta = {
        title: flags.title ?? live?.meta.title ?? null,
        icon: flags.clearIcon === true ? null : (flags.icon ?? live?.meta.icon ?? null),
        sidebar: flags.sidebar ?? live?.meta.sidebar ?? true,
        requireAdmin: flags.requireAdmin ?? live?.meta.requireAdmin ?? false
      };
      let body: unknown = live?.body ?? null;
      if (parsedFile !== undefined) {
        body = parsedFile;
      } else if (parsedPatch !== undefined) {
        if (live === undefined || live.body === null) {
          throw new ConflictError(
            `dashboard "${urlPath}" has no saved body to patch`,
            'Pass --file to save a body instead.'
          );
        }
        if (typeof live.body === 'string' || !isObject(live.body)) {
          throw new ConflictError(
            `dashboard "${urlPath}" has a string body and cannot be patched`,
            'Replace it with --file and --if-hash instead.'
          );
        }
        body = applyDashboardPatch(live.body, parsedPatch);
      }
      const desired: DashboardData = { meta, body };
      const issues = isObject(body)
        ? unknownRefs(referencesOfDashboard(body), await liveReferences(session, token))
        : [];
      requireKnownRefs(issues, flags);
      return { desired, extra: { issues: issueList(issues) } };
    }
  );
}

async function applyHelper(context: HactlContext, flags: ApplyFlags, id: string): Promise<void> {
  helperAdapter.checkId(id);
  const foreign = dashboardFlags(flags).filter((flag) => flag !== '--if-absent');
  if (foreign.length > 0) {
    throw new UsageError(`${foreign.join(', ')} only apply to dashboard`);
  }
  if ((flags.file !== undefined) === (flags.delete === true)) {
    throw new UsageError('hactl apply helper requires exactly one of --file <path|-> or --delete');
  }
  if (flags.ifHash !== undefined && flags.ifAbsent === true) {
    throw new UsageError('--if-hash and --if-absent cannot be combined');
  }
  if (flags.dryRun !== true && flags.ifHash === undefined && flags.ifAbsent !== true) {
    throw new UsageError(
      'hactl apply helper requires --if-hash <sha256> or --if-absent (or use --dry-run to preview)'
    );
  }
  const body = flags.file === undefined ? undefined : await readConfigInput(context, flags.file);
  const target = parseHelperId(id)!;
  const active = await resolveActiveContext(context);
  await applyStorage(context, active, flags, helperAdapter, id, async () => ({
    desired: normalizeHelper(target.domain, target.itemId, body as Record<string, unknown>)
  }));
}

export const applyCommand = buildCommand<ApplyFlags, [string, string], HactlContext>({
  docs: {
    brief: 'Create, update or delete an editor config, storage dashboard or helper',
    fullDescription: `Create, update or delete an editor config, storage dashboard or helper

Supports editor-managed \`automation\`, \`script\` and \`scene\` configs, named
storage-mode \`dashboard\`s and UI-created \`helper\`s. All need an admin token.
An authorization refusal fails with ha_error.

For \`automation\`, \`script\` and \`scene\`: cannot edit YAML-defined configs
(\`hactl check\` validates YAML without applying it). Creating fails with
conflict when a live entity already has the same config ID without an editor
config. Exactly one of --file or --delete is required. --file <path|-> gives
the config as a JSON object of the kind HA stores, e.g. {"trigger": ...,
"action": ...} for an automation, or - for standard input. Anything but a JSON
object, or an object holding a REDACTED placeholder, is a usage_error before
connecting. YAML is not accepted. --delete on a missing editor config fails
with not_found.

For \`dashboard\`: <id> is the exact URL path from \`hactl get dashboards\`.
The default dashboard is excluded. A dashboard's live hash covers its
metadata {title, icon, sidebar, requireAdmin} and its saved body, or null
when no body is saved. YAML-mode dashboards are read-only and fail with
conflict. In Home Assistant's recovery mode all dashboard reads and writes
fail with ha_error because HA hides stored bodies.

Creating: --if-absent creates a dashboard when the URL path is not listed.
--title is required and the path must contain a hyphen. --file then saves its
first body. When the path collides with any panel Home Assistant already
serves, apply fails with conflict without writing.

Metadata: --title <text>, --icon <mdi:*>, --clear-icon, --sidebar /
--no-sidebar and --require-admin / --no-require-admin update the dashboard
entry itself; the body is untouched.

Body: pass at most one of:
  --file <path|->   one YAML 1.2 mapping of JSON-compatible values (or - for stdin)
  --patch <path|->  one RFC 6902 JSON Patch array applied to the live object
Duplicate keys, custom tags (such as !include or !secret), non-JSON values,
alias bombs, oversized or deeply nested inputs, invalid patch operations,
non-mapping results and REDACTED placeholders are usage_error before connecting
or saving. A stored string body cannot be patched. Replace it with --file.

Deleting: --delete --if-hash <sha256> backs up the metadata and body, removes
the dashboard and verifies it is gone from the list.

A dashboard write can take several Home Assistant calls (create then body,
metadata then body). If a later call fails, apply reports which step
completed, the live hash and the apply --if-hash command that finishes it;
it does not undo completed steps.

For \`helper\`: <id> is <domain>.<id> with domain one of input_boolean,
input_button, input_datetime, input_number, input_select, input_text,
counter, timer or schedule, and <id> matching ^[a-z0-9]+(_[a-z0-9]+)*$.
--file <path|-> gives one JSON object of the domain's stored settings
without "id" (see \`hactl get helpers <id>\`); a missing "name" defaults to
the id. Outside --dry-run exactly one of --if-hash <sha256> or --if-absent is
required. A create sends the requested id as the name so HA assigns that id,
then fixes the name with a second call when the body names it otherwise; if
HA still assigns a different id, apply fails with ha_error naming the created
id and the --delete command to remove it. The stored helper is created with
entity <domain>.<id> when free. --delete --if-hash removes the helper and
the entity with it — the preview names that entity and its registry settings
are not restored by rollback. Home Assistant fills domain defaults and
formats (a counter's restore, a schedule's days and times); the reported
hash covers the stored form.

For --file and --patch, apply checks literal entity_id, device_id, area_id,
floor_id, label_id and action/service references in the desired body against
live states, registries and services; dashboard bodies also check the entity
ids in card entity values and entities items. It skips Jinja templates, the
entity keywords all and none, and values not shaped like <domain>.<service>.
Outside --dry-run, the first unknown reference fails with not_found unless
you pass --allow-unknown-refs.

Preconditions:
- automation, script, scene: --if-hash <sha256> from \`hactl get <kind>s <id>\`
  or a previous apply is optional. A different hash or a missing config fails
  with conflict without writing, except --delete on a missing config fails
  with not_found first.
- dashboard: outside --dry-run, exactly one of --if-hash <sha256> or
  --if-absent is required. --if-absent matches only an unlisted URL path; a
  listed dashboard fails with conflict and the hint names its current hash.
  Immediately before writing, apply rechecks the list, mode, recovery mode
  and live hash, failing with conflict on a mismatch.
Checks are client-side and cannot prevent writes racing after the check.

Before replacing or deleting an existing config or dashboard, apply writes
its raw, unredacted contents to ~/.local/state/hactl/backups/<backupId>.json
(or under $XDG_STATE_HOME/hactl/backups). A dashboard backup holds its
metadata and body, null when none is saved. Folders use mode 0700. Files are
written atomically with mode 0600 (subject to the umask) and never pruned. A
create with nothing live to keep writes no backup. If a backup would contain
the active token, apply fails with ha_error without writing the backup or
changing HA. Backups may contain other secrets.

After a write, the body is read back and must match the input. After a delete,
the config must be gone. For automations, scripts and scenes, comparisons
ignore key order and the top-level "id", and allow an automation's trigger,
condition and action to be renamed to triggers, conditions and actions, and an
automation or script step's service key to be renamed to action. For
dashboards, canonical JSON (sorted keys, preserved sequence order, unknown
card keys kept) is compared. Read-back verifies persistence, not frontend
rendering. A mismatch fails with ha_error after the write, with a rollback
hint if a backup exists.

--dry-run writes nothing and still checks --if-hash and --if-absent. It
prints redacted JSON {operation, kind, id, currentHash, absent, nextHash,
diff, issues}. "currentHash" is omitted when the target does not exist;
"absent": true appears for an unlisted dashboard. "nextHash" hashes the
desired form and is omitted for a delete. "diff" lists {path, before, after}
with an absent side omitted. "issues" lists unknown references as {path,
kind, reference}. Empty lists are []. Recognizable secrets print as REDACTED.
Others may not.

Success prints JSON {operation, kind, id, hash, backupId, verified: true}.
"operation" is create, update, delete or noop. "hash" is the read-back hash,
the existing hash for noop, or omitted for delete. "backupId" appears only
when a backup was written. For a dashboard it protects the metadata and body.

  hactl apply automation evening_lights --file automation.json
  hactl apply script nightly_cleanup --file - < script.json
  hactl apply scene movie_night --delete
  hactl apply automation evening_lights --file automation.json --dry-run
  hactl apply dashboard energy-overview --if-absent --title Energy --file dashboard.yaml
  hactl apply dashboard energy-overview --patch patch.json --if-hash 9f86d081884c7d659a2feaa0c55ad015
  hactl apply dashboard energy-overview --no-sidebar --if-hash 9f86d081884c7d659a2feaa0c55ad015
  hactl apply dashboard energy-overview --delete --if-hash 9f86d081884c7d659a2feaa0c55ad015
  hactl apply helper input_number.target_temp --file target.json --if-absent`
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
        brief: 'Delete the config or dashboard instead of writing one'
      },
      dryRun: {
        kind: 'boolean',
        optional: true,
        brief: 'Print the operation, hashes, diff and unknown references without writing'
      },
      ifHash: {
        kind: 'parsed',
        parse: parseHash,
        optional: true,
        brief: 'Fail conflict unless the stored config or dashboard still has this hash',
        placeholder: 'sha256'
      },
      ifAbsent: {
        kind: 'boolean',
        optional: true,
        brief: 'Dashboard only: fail conflict unless the URL path is not a listed dashboard'
      },
      allowUnknownRefs: {
        kind: 'boolean',
        optional: true,
        brief: 'Write even when the config contains unknown references'
      },
      title: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Dashboard title; required when creating with --if-absent',
        placeholder: 'text'
      },
      icon: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Dashboard icon such as mdi:view-dashboard',
        placeholder: 'icon'
      },
      clearIcon: {
        kind: 'boolean',
        optional: true,
        brief: 'Remove the dashboard icon'
      },
      sidebar: {
        kind: 'boolean',
        optional: true,
        withNegated: true,
        brief: 'Show or hide the dashboard in the sidebar (--sidebar / --no-sidebar)'
      },
      requireAdmin: {
        kind: 'boolean',
        optional: true,
        withNegated: true,
        brief: 'Restrict the dashboard to admins (--require-admin / --no-require-admin)'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'Kind: automation, script, scene, dashboard or helper',
          placeholder: 'kind',
          parse: String
        },
        {
          brief: 'Config ID, dashboard URL path or helper <domain>.<id>',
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
    if (kind === 'helper') {
      await applyHelper(this, flags, id);
      return;
    }
    const foreign = dashboardFlags(flags);
    if (foreign.length > 0) {
      throw new UsageError(`${foreign.join(', ')} only apply to dashboard`);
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
    checkLiveGuard(current === null ? null : configHash(current), flags, {
      name: `${kind} "${id}"`,
      absent: 'does not exist',
      present: 'exists',
      hint: `Review the current config and hash with \`hactl get ${kind}s ${id}\` before retrying.`,
      absentHint: 'Check the config ID, or omit --if-hash if you intend to create a config.'
    });
    let issues: readonly Reference[] = [];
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
      requireKnownRefs(issues, flags);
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
            issues: issueList(issues)
          }),
          token
        )
      );
      return;
    }
    if (operation === 'noop') {
      printJson(
        this,
        compact({
          operation,
          kind,
          id,
          hash: configHash(current),
          verified: true
        })
      );
      return;
    }
    let backupId: string | undefined;
    if (current !== null) {
      refuseTokenBackup(`${kind} "${id}"`, 'config', current, token);
      backupId = await backUp(this, active, { kind, id, config: current });
    }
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
        throw new HaError(`${kind} "${id}" still exists after the delete`, rollbackHint(backupId));
      }
    } else {
      if (saved === null || !sameConfig(kind, saved, body)) {
        throw new HaError(
          `the saved ${kind} "${id}" does not match what was sent`,
          rollbackHint(backupId)
        );
      }
      hash = configHash(saved);
    }
    printJson(this, compact({ operation, kind, id, hash, backupId, verified: true }));
  }
});
