import { buildCommand, buildRouteMap } from '@stricli/core';
import type { HactlContext } from '../context.ts';
import { resource } from '../sync-workspace.ts';
import {
  applySync,
  enroll,
  exportConfig,
  inspectJournal,
  planSync,
  releaseConfig
} from '../sync.ts';

const positional = (placeholder: string, brief: string) => ({ placeholder, brief, parse: String });
const kindArg = positional(
  'kind',
  'Resource kind: automation, script, scene, dashboard, helper or custom-component'
);
const idArg = positional(
  'id',
  'Exact config ID: editor config ID, dashboard url_path, helper <domain>.<id> or component domain'
);
const checkoutSafety = `Use a trusted checkout that no one else writes to while hactl runs.
Sync does not defend against concurrent writers swapping paths or symlinks.`;

const lostState = `Enrollment, baselines, plans and journals live in hactl's private
state folder ($XDG_STATE_HOME/hactl/sync, default ~/.local/state/hactl/sync),
not in the workspace or Git. A new checkout, another machine or lost state
needs \`hactl sync enroll\` again and starts without baselines: entries whose
local body matches HA then plan as converged and an approved apply records
their baselines, while differing entries need \`hactl sync adopt <kind> <id>
--overwrite\`, which takes HA's side (Git keeps the replaced local body).
Losing that state also forgets prunes not yet applied: their resources stay in
Home Assistant unmanaged instead of being deleted.`;

const enrollCommand = buildCommand<{ replace?: boolean }, [string, string], HactlContext>({
  docs: {
    brief: 'Confirm the selected target and enroll this workspace locally',
    fullDescription: `Confirm the selected target and enroll this workspace locally

Confirms the exact locally selected context name and normalized URL without
changing either. Prints enrollmentId, context and URL as JSON without
contacting HA. The enrollment also pins the context's SSH target and install
route for custom-component entries. The first component read pins the resolved
config folder, and a later route change refuses component operations until you
re-enroll with --replace, which discards usable baselines and plans for this
checkout while retaining journal history.

HA provides no stable instance ID: a different instance at the same URL is not
detected. If the instance is replaced, re-enroll with --replace.

${lostState}`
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

const adoptCommand = buildCommand<
  { overwrite?: boolean; path?: string },
  [string, string],
  HactlContext
>({
  docs: {
    brief: 'Export one live config and begin tracking it',
    fullDescription: `Export one live config and begin tracking it

Reads one live config and adds its body and manifest entry in this workspace: a
JSON file for editor kinds and helpers, a YAML file (dashboard-<id>.yaml) for
dashboards and a directory (custom_components/<domain>) for custom components.
Dashboard entries also gain a meta block with title, icon, sidebar and
requireAdmin. Dashboards must be listed storage dashboards; a listed one
without a stored body adopts an empty body that plans its first save. YAML-mode
and unlisted ones are unavailable, as are YAML-defined helpers.
Components use the enrolled SSH route and require the domain in the context's
allowlist. Never overwrites a local entry or file without --overwrite and does
not change HA. On
success prints kind, ID, operation and local file or dir as JSON. Refuses to
export a body shared redaction would change, naming the resource and the first
offending JSON path or file line with its reason. A successful export is not a
guarantee that it is safe to commit.

--path writes a new entry's file or component directory at the given
workspace-relative path instead of the kind default; missing parent folders
are created. Without --path, an optional "layout" object in hactl-sync.json
maps a sync kind to a path template containing {id} exactly once, for example
{"version":2,"layout":{"automation":"automations/{id}.json"},"resources":[]}.
Existing entries keep their path: --path and layout only place new entries,
adopt --overwrite and sync pull keep the entry's path, and --path with
--overwrite is refused. Moving an adopted file stays a manual rename plus a
manifest edit. Paths must stay inside the workspace with the kind's file type
and must not collide with another entry or an existing file.

--overwrite replaces the local body of an existing manifest entry that has no
baseline with the live one, keeping the entry's path (and a dashboard's meta
refreshed from live) and recording the baseline. It is how entries are adopted
again after a fresh checkout or lost state (see \`hactl sync enroll --help\`);
it refuses an entry that already has a baseline (use \`hactl sync pull\` for
HA-only drift) or an ID with no manifest entry.

${lostState}`
  },
  parameters: {
    flags: {
      overwrite: {
        kind: 'boolean',
        optional: true,
        brief: 'Replace the local body of a manifest entry that has no baseline with the live one'
      },
      path: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Write a new entry to this workspace-relative file or directory',
        placeholder: 'path'
      }
    },
    positional: { kind: 'tuple', parameters: [kindArg, idArg] }
  },
  async func(this: HactlContext, flags, kind, id) {
    await exportConfig(
      this,
      resource(kind, id),
      'adopt',
      false,
      flags.overwrite === true,
      flags.path
    );
  }
});

const pullCommand = buildCommand<{ acceptDeletion?: boolean }, [string, string], HactlContext>({
  docs: {
    brief: 'Import HA-only drift for one explicitly owned config',
    fullDescription: `Import HA-only drift for one explicitly owned config

${checkoutSafety}
Rereads the named config and replaces the local body and baseline only for
HA-only drift. Does not adopt implicitly, overwrite local edits or change HA.
--accept-deletion imports a confirmed HA deletion for editor configs,
dashboards and helpers by removing the manifest entry, its body file and its
baseline; component deletions are never imported. A listed dashboard whose
body disappeared keeps its entry and is not pulled.
A component pull replaces the owned directory only after writing and verifying
a temporary sibling. Prints kind, ID, operation and local file, dir or deleted
as JSON. Refuses to export a body shared redaction would change, naming the
resource and the first offending JSON path or file line with its reason. A
successful export is not a guarantee that it is safe to commit.`
  },
  parameters: {
    flags: {
      acceptDeletion: {
        kind: 'boolean',
        optional: true,
        brief: 'Import confirmed HA absence by removing the entry, its file and its baseline'
      }
    },
    positional: { kind: 'tuple', parameters: [kindArg, idArg] }
  },
  async func(this: HactlContext, flags, kind, id) {
    await exportConfig(this, resource(kind, id), 'pull', flags.acceptDeletion === true);
  }
});

const releaseCommand = buildCommand<{}, [string, string], HactlContext>({
  docs: {
    brief: 'Stop managing an owned config without changing HA',
    fullDescription: `Stop managing an owned config without changing HA

Removes the named manifest entry, its body file or component directory and its
baseline, so the workspace no longer owns the ID and the next plan does not
mention it. Home Assistant is not contacted or changed: the resource keeps
running there unmanaged. This resolves a prune blocked because HA changed the
resource — release forgets the ownership instead of deleting it. An ID with a
baseline but no manifest entry releases by forgetting only the baseline; an ID
with neither fails not_found.

An entry whose local body differs from its baseline refuses with conflict,
because releasing would discard changes that were not applied: apply them
first or restore the entry. An entry without a baseline releases without that
check. Like adopt and pull, an interrupted release finishes its bookkeeping on
the next sync command. Prints kind, ID, operation and the removed file or dir
as JSON.

${lostState}`
  },
  parameters: {
    positional: { kind: 'tuple', parameters: [kindArg, idArg] }
  },
  async func(this: HactlContext, _flags, kind, id) {
    await releaseConfig(this, resource(kind, id));
  }
});

const planCommand = buildCommand<{ summary?: boolean }, [], HactlContext>({
  docs: {
    brief: 'Review three-way drift without writing to HA',
    fullDescription: `Review three-way drift without writing to HA

Prints redacted JSON with the planId, context, URL and outcomes in manifest
order. Each outcome is unchanged, local-only, HA-only, converged, divergent or
unavailable, showing the candidate operations, changed fields and blocking
issues. Field changes print as {path, live, local} with an absent side omitted:
"live" is Home Assistant's current value and "local" the workspace's desired
value. For custom components the file lists print as {added, changed, removed}
relative to live: "added" files exist only locally, "removed" only on the
instance. An HA-only outcome means HA moved away from the baseline; apply
leaves it untouched — import the drift with \`hactl sync pull <kind> <id>\`.

The workspace declares the owned set: an ID with an accepted baseline but no
manifest entry plans after the entries as a delete, marked "pruned": true in
the review and --summary rows. A pruned item proposes a delete only while HA
still matches its baseline, plans as converged when HA confirms it is gone
(and apply then forgets the baseline without a write), and is blocked when HA
changed it — restore the entry and pull, or stop managing it with
\`hactl sync release <kind> <id>\`. A removed custom-component entry prunes its
whole folder, blocked while a config entry still uses the domain — remove it
with \`hactl integration delete <entry-id>\`. Component setup through YAML
configuration is not detected.

Lists match elements by content instead of index. Elements equal on both
sides anchor the comparison; the rest pair by shape — the value type, then
the first of action, service, type, condition, trigger or platform with its
value, then the first step key of variables, delay, wait_template,
wait_for_trigger, choose, if, repeat, parallel, sequence, event, scene or
stop, then the key set — and alias, id, enabled and continue_on_error never
change a shape. Inserted elements print {path, change: "inserted", local},
removed {livePath, change: "removed", live} and moved {path, livePath,
change: "moved"}: path uses local indexes, livePath live ones. Only equal
content moves; a changed and moved element shows as removed and inserted.
Changes inside a matched element keep the local path and add livePath when
the indexes differ. Entries print by local index, a removed element just
before the element that followed it. When a gap holds more than 10,000
element pairs it falls back to positional pairing. --summary prints the same
planId with counts per outcome and per operation and one line per entry —
kind, ID, outcome, operation, blocked reason and change count — instead of
field changes; the saved plan applies the same way.

References are checked against live data, not a full schema or
dependency graph. An existing config without a baseline plans as converged when
it matches HA and divergent otherwise. New IDs require confirmed API absence
and no live YAML collision. The review is not a deployable export. The private
plan contains only metadata. Apply it with
\`hactl sync apply <plan-id> --approve <plan-id>\`.

${lostState}`
  },
  parameters: {
    flags: {
      summary: {
        kind: 'boolean',
        optional: true,
        brief: 'Print counts and one line per entry instead of field changes'
      }
    }
  },
  async func(this: HactlContext, flags) {
    await planSync(this, flags.summary === true);
  }
});

const applyCommand = buildCommand<{ approve: string }, [string], HactlContext>({
  docs: {
    brief: 'Apply an exact reviewed plan to Home Assistant',
    fullDescription: `Apply an exact reviewed plan to Home Assistant

${checkoutSafety}
Requires the same plan ID positionally and in --approve. Checks the enrolled
target, local inputs, references and all write preconditions before any write.
Each operation rechecks live state just before dispatch, client-side, not
atomic compare-and-swap. Only a pruned ID — owned by an accepted baseline but
removed from the manifest — can be deleted. HA-only changes stay untouched.
Stops at the first failure. Earlier verified writes stay in place.

Success prints JSON {journalId, planId, phase, persistenceVerified}. Once
journaling begins, a failure leaves stdout empty and gives a journal ID in the
stderr hint. Inspect it with \`hactl sync journal\`. An interrupted apply or an
unknown outcome is reconciled on the next approved apply, without replay or
rollback, and requires a fresh plan. Sync preimages are not standalone rollback
backups. Read-back verifies API persistence, not activation, reload or runtime
health.`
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
operations (kind, ID, operation and a verified, failed, unknown or unattempted
outcome). Reveals no preimages and changes nothing. After an interruption, the
next approved apply reconciles verifiable results and refuses further writes.
Read the journal and generate a fresh plan.`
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
    journal: journalCommand,
    release: releaseCommand
  },
  docs: {
    brief: 'Review and deploy explicitly owned configs',
    fullDescription: `Review and deploy explicitly owned configs

Use the current directory as the workspace. Sync does not search parents or run
Git. ${checkoutSafety}
Each checkout needs separate enrollment. Create hactl-sync.json with strict
version 2:
  {"version":2,"resources":[{"kind":"script","id":"example","file":"example.json"}]}
Use a relative JSON object body file (no symlinks; .yaml/.yml for dashboards).
A missing file is an error. The workspace declares the owned set: an ID with
an accepted baseline but no manifest entry is proposed as a delete (a prune)
in the reviewed plan.
An optional "layout" object maps a sync kind to a path template containing
{id} exactly once, e.g. {"automation":"automations/{id}.json"}: adopt uses it
unless --path overrides it. Existing entries keep their path; moving a file
stays a manual rename plus a manifest edit.

  enroll <context> <url>  Confirm the selected local target. --replace resets its baseline.
  adopt <kind> <id>       Export one live config. --path places a new entry;
                          --overwrite re-adopts an unbaselined entry.
  plan                    Read HA and save a private plan. Print redacted review JSON.
  pull <kind> <id>        Import selected HA-only drift. --accept-deletion imports absence.
  apply <id> --approve <id>
                          Approve and apply exactly the reviewed plan, with private journaling.
  journal <id>            Read a redacted journal locally without contacting HA.
  release <kind> <id>     Stop managing an ID without contacting HA:
                          removes the entry, its file or dir and its baseline.

Only apply can change HA. After interruption or an unknown outcome, sync
reconciles only verified results before requiring a fresh plan: no replay or
automatic undo. For interrupted adopt/pull, sync verifies local files before
finishing bookkeeping or requires local repair. State is private under the
sync/ state subfolder.

${lostState}

Manifest entries are {kind, id, file} for editor kinds and helpers (JSON bodies;
helper ids are <domain>.<id>), {kind: dashboard, id, file, meta} for dashboards
(.yaml/.yml bodies plus a required meta block with title, icon, sidebar and
requireAdmin), {kind: custom-component, id: <domain>, dir: <path>} for components.
Sync reads editor configs through the REST API and dashboards and helpers
through the WebSocket API. Components go through the enrolled SSH route and
require the domain in the context's allowlist. The workspace cannot grant SSH
targets, containers or allowlist entries. Only API-visible backing-file drift is
detectable for editor kinds, not arbitrary host edits. Recovery mode, YAML-mode
and unlisted dashboards, and YAML-defined helpers are unavailable. A listed
dashboard without a stored body is owned and reports drift; its removal is
never pulled. Sync removes live component files the workspace folder no longer
contains and purges a pruned component's folder, but HA-side component
deletions are never imported.
Sync never reloads or restarts HA. A verified component
change marks the journal op restartRequired. Read-back verifies persistence, not asynchronous
reload, runtime activation or health. HA exposes no stable instance ID, so a
different instance at the same URL is not detected. Enroll it with --replace.`
  }
});
