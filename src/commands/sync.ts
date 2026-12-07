import { buildCommand, buildRouteMap } from '@stricli/core';
import type { HactlContext } from '../context.ts';
import { resource } from '../sync-workspace.ts';
import { applySync, enroll, exportConfig, inspectJournal, planSync } from '../sync.ts';

const positional = (placeholder: string, brief: string) => ({ placeholder, brief, parse: String });
const kindArg = positional(
  'kind',
  'Resource kind: automation, script, scene, dashboard or custom-component'
);
const idArg = positional(
  'id',
  'Exact config ID: editor config ID, dashboard url_path or component domain'
);
const checkoutSafety = `Use a trusted checkout that no one else writes to while hactl runs.
Sync does not defend against concurrent writers swapping paths or symlinks.`;

const enrollCommand = buildCommand<{ replace?: boolean }, [string, string], HactlContext>({
  docs: {
    brief: 'Confirm the selected target and enroll this workspace locally',
    fullDescription: `Confirm the selected target and enroll this workspace locally

Confirm the exact locally selected context name and normalized URL without changing either.
Prints enrollmentId, context and URL as JSON, without contacting HA. The enrollment also
pins the context's SSH target and install route for custom-component entries; the first
component read pins the resolved config folder, and any later route change refuses
component operations until you re-enroll with --replace. Use --replace to
discard usable baselines and plans for this checkout, while retaining journal history.
HA provides no stable instance ID: a different instance at the same URL is not detected.
If the instance is replaced, explicitly re-enroll with --replace.`
  },
  parameters: {
    flags: {
      replace: {
        kind: 'boolean',
        optional: true,
        brief: 'Start a new enrollment and baseline lineage'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [
        positional('context', 'Selected local context name'),
        positional('url', 'Selected Home Assistant base URL')
      ]
    }
  },
  async func(this: HactlContext, flags, context, url) {
    await enroll(this, context, url, flags.replace === true);
  }
});

const adoptCommand = buildCommand<{}, [string, string], HactlContext>({
  docs: {
    brief: 'Export one live config and begin tracking it',
    fullDescription: `Export one live config and begin tracking it

Reads one live config and adds its body and manifest entry in this workspace: a JSON
file for editor kinds, a YAML file (dashboard-<id>.yaml) for dashboards and a
directory (custom_components/<domain>) for custom components. Dashboards must be
listed storage dashboards; YAML-mode and unlisted ones are unavailable. Components
use the enrolled SSH route and require the domain in the context's allowlist.
Will not overwrite a local entry or file and does not change HA. On success, prints
kind, ID, operation and local file or dir as JSON. Refuses to export a body shared
redaction would change; a successful export is not a guarantee that it is safe to
commit.`
  },
  parameters: { positional: { kind: 'tuple', parameters: [kindArg, idArg] } },
  async func(this: HactlContext, _flags, kind, id) {
    await exportConfig(this, resource(kind, id), 'adopt');
  }
});

const pullCommand = buildCommand<{ acceptDeletion?: boolean }, [string, string], HactlContext>({
  docs: {
    brief: 'Import HA-only drift for one explicitly owned editor config',
    fullDescription: `Import HA-only drift for one explicitly owned editor config

${checkoutSafety}
Rereads the named config and replaces the local body and baseline only for HA-only drift.
Does not adopt implicitly, overwrite local edits or change HA. --accept-deletion is
only for editor kinds: it imports a confirmed HA deletion as a tombstone; dashboard
and custom-component deletions are never imported (sync refuses them outright).
A component pull replaces the owned directory only after writing and verifying a
temporary sibling. Prints kind, ID, operation and local file, dir or deleted as JSON.
Refuses to export a body shared redaction would change; a successful export is not a
guarantee that it is safe to commit.`
  },
  parameters: {
    flags: {
      acceptDeletion: {
        kind: 'boolean',
        optional: true,
        brief: 'Import confirmed HA absence as a local tombstone'
      }
    },
    positional: { kind: 'tuple', parameters: [kindArg, idArg] }
  },
  async func(this: HactlContext, flags, kind, id) {
    await exportConfig(this, resource(kind, id), 'pull', flags.acceptDeletion === true);
  }
});

const planCommand = buildCommand<{}, [], HactlContext>({
  docs: {
    brief: 'Review three-way drift without writing to HA',
    fullDescription: `Review three-way drift without writing to HA

Prints redacted JSON containing the planId, context, URL and outcomes in manifest order.
Each outcome is unchanged, local-only, HA-only, converged, divergent or unavailable.
Shows the candidate operations, changed fields and blocking issues; references are
checked against live data, not a full schema or dependency graph. An existing config
without a baseline requires adoption. New IDs require confirmed API absence and
no live YAML collision. The review is not a deployable export; the private plan
contains only metadata. Use sync apply <plan-id> --approve <plan-id> after review.`
  },
  parameters: {},
  async func(this: HactlContext) {
    await planSync(this);
  }
});

const applyCommand = buildCommand<{ approve: string }, [string], HactlContext>({
  docs: {
    brief: 'Apply an exact reviewed plan to Home Assistant',
    fullDescription: `Apply an exact reviewed plan to Home Assistant

${checkoutSafety}
Requires the same plan ID positionally and in --approve. Checks the enrolled target,
local inputs, references and all write preconditions before any write. Each operation
rechecks live state just before dispatch: this is client-side, not atomic compare-and-swap.
Only explicit tombstones with accepted ownership can delete. HA-only changes stay untouched.
Stops at the first failure; earlier verified writes stay in place. Success prints a JSON
journalId, planId, phase and persistenceVerified. After journaling begins, a failure leaves
stdout empty and gives a journal ID in the stderr hint. Inspect it with sync journal.
An interrupted apply or unknown outcome is reconciled on the next approved apply, without replay or rollback, and
requires a fresh plan. Private sync preimages are not standalone rollback backups.
Read-back verifies API persistence, not activation, reload completion or runtime health.`
  },
  parameters: {
    flags: {
      approve: { kind: 'parsed', parse: String, brief: 'The same plan ID, as explicit approval' }
    },
    positional: {
      kind: 'tuple',
      parameters: [positional('plan-id', 'Private plan ID from sync plan')]
    }
  },
  async func(this: HactlContext, flags, id) {
    await applySync(this, id, flags.approve);
  }
});

const journalCommand = buildCommand<{}, [string], HactlContext>({
  docs: {
    brief: 'Inspect a local apply journal without contacting HA',
    fullDescription: `Inspect a local apply journal without contacting HA

Prints redacted JSON with journalId, planId, target context and URL, phase and
operations (kind, ID, operation, and verified, failed, unknown or unattempted outcome).
Does not contact HA, reveal preimages or change local state. After an interruption,
the next approved apply reconciles verifiable results and refuses further writes;
read the journal and generate a fresh plan.`
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [positional('journal-id', 'Journal ID from an apply result or stderr hint')]
    }
  },
  async func(this: HactlContext, _flags, id) {
    await inspectJournal(this, id);
  }
});

export const syncRoutes = buildRouteMap({
  routes: {
    enroll: enrollCommand,
    adopt: adoptCommand,
    plan: planCommand,
    pull: pullCommand,
    apply: applyCommand,
    journal: journalCommand
  },
  docs: {
    brief: 'Review and deploy explicitly owned editor configs',
    fullDescription: `Review and deploy explicitly owned editor configs

Use the current directory as the workspace; sync does not search parents or run Git.
${checkoutSafety}
Each checkout needs separate enrollment. Create hactl-sync.json with strict version 1:
  {"version":1,"resources":[{"kind":"script","id":"example","file":"example.json"}]}
Use a relative JSON object body file (no symlinks), or replace "file" with "delete":true
to propose deletion of an already enrolled ID. A missing file is an error; removing
an entry never deletes it in HA.

  enroll <context> <url>  Confirm the selected local target; --replace resets its baseline.
  adopt <kind> <id>       Export one live editor config without overwriting local files.
  plan                   Read HA and save a private plan; print redacted review JSON.
  pull <kind> <id>        Import selected HA-only drift; --accept-deletion imports absence.
  apply <id> --approve <id>
                         Approve and apply exactly the reviewed plan, with private journaling.
  journal <id>            Read a redacted journal locally without changing state or contacting HA.

Only apply can change HA. The last live check is client-side, not atomic compare-and-swap.
An apply's stderr hint gives its journal ID after journaling starts. After interruption or an unknown outcome, sync
reconciles only verified results before requiring a fresh plan: no replay or automatic undo.
For interrupted adopt/pull, sync verifies local files before finishing bookkeeping or
requires local repair. State is private under the sync/ state subfolder.

Manifest entries are {kind, id, file} for editor kinds and dashboards (JSON, or .yaml/.yml
for dashboards), {kind: custom-component, id: <domain>, dir: <path>} for components,
and {kind, id, delete: true} tombstones for editor kinds only. Sync reads editor configs
through the REST API and dashboards through the WebSocket API; components go through the
enrolled SSH route and require the domain in the context's component allowlist -- the
workspace itself cannot grant SSH targets, containers or allowlist entries. Only
API-visible backing-file drift is detectable for editor kinds, not arbitrary host edits.
Recovery mode, YAML-mode and unlisted dashboards are unavailable; a listed dashboard
without a stored body counts as absent. Sync never removes live files or imports
dashboard/component deletions, and a verified component change marks the journal op
restartRequired: restarting HA is a separate manual action. Sync never
explicitly reloads or restarts HA. Read-back verifies persistence, not asynchronous
reload, runtime activation or health. HA exposes no stable instance ID; a different
instance at the same URL is not detected, so explicitly enroll it with --replace.`
  }
});
