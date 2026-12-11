import { buildCommand, buildRouteMap } from '@stricli/core';
import type { HactlContext } from '../context.ts';
import { UsageError } from '../errors.ts';
import { isSyncKind, syncPull, syncPush, type SyncKind } from '../sync.ts';

const parseKind = (input: string): SyncKind => {
  if (!isSyncKind(input)) {
    throw new UsageError(
      `<kind> must be automation, script, scene, helper, dashboard or component, not "${input}"`
    );
  }
  return input;
};

const layout = `The workspace is the current directory: \`automations/<id>.yaml\`,
\`scripts/<id>.yaml\`, \`scenes/<id>.yaml\`, \`helpers/<domain>.<id>.yaml\`,
\`dashboards/<url-path>.yaml\` and \`custom_components/<domain>/\` (mirrored
exactly). Each file holds what \`hactl apply --file\` accepts for its kind, and
storage configs cannot use \`!secret\`, so pulled files may hold credentials
such as webhook IDs. Everything else — including \`hactl-lock.json\`, which lists
the managed IDs per kind — is ignored; remove an ID from the lock by hand to
stop managing it. Committing a \`.hactl.json\` ("context") in the workspace pins
the target context for every clone.`;

const pullCommand = buildCommand<Record<string, never>, [SyncKind?, string?], HactlContext>({
  docs: {
    brief: 'Write live items into the workspace and lock them',
    fullDescription: `Write live items into the workspace and lock them

${layout}

With <kind> <id>, writes the live item's file form to its workspace path
(replacing an existing file, or mirroring the live tree for a component) and
adds the ID to hactl-lock.json. An item \`hactl get\` cannot read in file form,
such as a YAML-defined automation, fails as \`get\` does and writes nothing.
Without arguments, refreshes every locked ID and removes the file and lock
entry of any ID HA no longer has. Pull changes only this machine — it never
writes to Home Assistant and never invokes Git.

  hactl sync pull
  hactl sync pull automation evening_lights`
  },
  parameters: {
    flags: {},
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'Kind: automation, script, scene, helper, dashboard or component',
          placeholder: 'kind',
          parse: parseKind,
          optional: true
        },
        { brief: 'Item id', placeholder: 'id', parse: String, optional: true }
      ]
    }
  },
  async func(this: HactlContext, _flags, kind, id) {
    if ((kind === undefined) !== (id === undefined)) {
      throw new UsageError('sync pull takes both <kind> and <id>, or neither');
    }
    await syncPull(this, kind, id);
  }
});

const pushCommand = buildCommand<
  { dryRun?: boolean; allowUnknownRefs?: boolean },
  [],
  HactlContext
>({
  docs: {
    brief: 'Apply the workspace to Home Assistant in dependency order',
    fullDescription: `Apply the workspace to Home Assistant in dependency order

${layout}

Plans one \`hactl apply\` per file or lock entry: a locked file is an update or
no-op, an unlocked file is a create (an update taking ownership when HA already
has that ID), and a locked ID without a file is a delete. IDs neither locked
nor present as files are never read or changed.

Before writing, every file is parsed and every pre-write check runs — including
references, where helpers and scripts the same push creates count as known.
Creates and updates run in the order helpers, scripts, scenes, automations,
dashboards, components; deletes in reverse. Each operation is a verified apply
and the lock is rewritten after each one, so a stopped push can be rerun.
The first failure stops the push, naming the item and how many operations
completed. On success prints { "operations", "restartRequired" }: one
{ "kind", "id", "operation" } per write and restartRequired when a component
changed — push never reloads, checks the configuration or restarts HA.

The workspace is the source of truth: push overwrites HA-side edits made since
the last pull without detecting them. Before pushing, run \`hactl sync pull\`,
inspect \`git diff\`, then \`hactl sync push --dry-run\`.

--dry-run writes nothing — not HA, the workspace or the lock — and prints the
planned non-noop operations as a JSON array of
{ "kind", "id", "operation", "diff", "issues" }, as \`hactl apply --dry-run\`
reports them.

  hactl sync push
  hactl sync push --dry-run`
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
      }
    },
    positional: { kind: 'tuple', parameters: [] }
  },
  async func(this: HactlContext, flags) {
    await syncPush(this, flags);
  }
});

export const syncRoutes = buildRouteMap({
  routes: { pull: pullCommand, push: pushCommand },
  docs: {
    brief: 'Keep workspace files and Home Assistant items in sync',
    fullDescription: `Keep workspace files and Home Assistant items in sync

${layout}

\`hactl sync pull\` writes live items into the workspace and locks them;
\`hactl sync push\` applies the workspace to Home Assistant. hactl keeps no
state outside the workspace, never invokes Git and never reloads or restarts:
the files, the lock and Home Assistant are all there is.

  hactl sync pull automation evening_lights
  hactl sync pull
  hactl sync push --dry-run
  hactl sync push`
  }
});
