import { buildCommand } from '@stricli/core';
import {
  applyKinds,
  isApplyKind,
  runApply,
  type ApplyFlags,
  type ApplyKind
} from '../apply/apply.ts';
import type { HactlContext } from '../cli/context.ts';
import { UsageError } from '../cli/errors.ts';
import { capabilityTable } from '../concepts/index.ts';

/** Parses an --if-hash value: the 64-digit hex SHA-256 a dry run or get printed, lowercased. */
function parseHash(input: string): string {
  if (!/^[a-f0-9]{64}$/i.test(input)) {
    throw new UsageError('--if-hash must be a 64-digit hexadecimal SHA-256 hash');
  }
  return input.toLowerCase();
}

const parseKind = (input: string): ApplyKind => {
  if (!isApplyKind(input)) {
    throw new UsageError(`<kind> must be ${applyKinds.join(', ')}, not "${input}"`);
  }
  return input;
};

export const applyCommand = buildCommand<ApplyFlags, [ApplyKind, string], HactlContext>({
  docs: {
    brief:
      'Create, update or delete a stored item: config, registry record, dashboard, helper, integration or component',
    fullDescription: `Create, update or delete a stored item: config, registry record, dashboard, helper, integration or component

\`hactl apply <kind> <id>\` writes one Home Assistant item. Kinds:

  automation, script, scene   editor-managed configs; the file is the config
                            HA stores, e.g. {"trigger": ..., "action": ...}
  helper                    <domain>.<id>: a UI-created helper of
                            input_boolean, input_button, input_datetime,
                            input_number, input_select, input_text, counter,
                            timer or schedule; the file is its stored settings
                            without "id" (\`hactl get helpers <id>\` prints them)
  dashboard                 a named storage dashboard's URL path; the file is
                            { title, icon, sidebar, requireAdmin, config },
                            "config" the body, omitted for no saved body
  area, floor, label        registry records; the file holds the fields
                            \`hactl get\` prints except id. Fields present are
                            set, null clears, omitted fields are kept. When <id>
                            does not exist the item is created from "name" and
                            the output's id is the one HA assigned
  entity, device            registry metadata: name, icon, area, labels,
                            aliases, hidden, disabled for entities (plus
                            entityId to rename); name, area, labels, disabled
                            for devices. Merged like areas; neither creates
  integration               a config entry id; only --delete, which lists the
                            impact in the preview and reports requireRestart
  component                 a custom_components/<domain> tree; takes
                            --dir <path> instead of --file and mirrors it
                            exactly, removing live files the tree omits

Input: exactly one of --file <path|-> or --delete, as the kind allows.
--file holds one YAML 1.2 or JSON mapping of JSON-compatible values; - reads
standard input. Duplicate keys, custom tags such as !include or !secret,
non-JSON values, non-mapping documents and oversized or deeply nested input
are usage_error before connecting. An unknown kind or disallowed flag fails
the same way.

Before writing an automation, script, scene, dashboard, area, entity or
device, apply checks literal entity, area, device, floor, label and service
references against the live instance, skipping Jinja templates and the entity
keywords all and none. An unknown reference fails with not_found unless
--allow-unknown-refs is given; --dry-run lists them in "issues".

A submitted item equal to the live one is a noop that writes nothing. Without
--if-hash apply writes unconditionally; with it, the live hash must match or
apply fails with conflict and writes nothing. The hash is the SHA-256 of the
canonical JSON of the item in file form (a component: its sorted file
manifest) and is printed by every preview, and by \`hactl get\` for configs,
helpers, dashboards and components.

After a write the item is read back and must match, after a delete it must be
gone; the result is { operation, kind, id, hash, verified: true }, hash omitted
after a delete. A component change adds restartRequired: true — apply does not
restart; \`hactl restart\` does. An integration delete adds requireRestart.

--dry-run writes nothing and prints
{ operation, kind, id, hash, diff, issues }: operation is create, update,
delete or noop, hash the live hash (omitted when absent), diff the changed
paths with "live" and "local" values (added, changed and removed files for a
component; owned entities and device impact for an integration) and issues the
unknown references.

Special rules: editor configs cannot be created over a same-id YAML-defined
item; helpers and YAML-mode dashboards defined in YAML are read-only;
dashboard creates need "title" and a hyphen in the path, and the path must not
collide with a panel HA already serves; entity deletes only remove orphaned
entries; a component --delete is conflict while an integration entry uses the
domain. Reloading an integration is \`hactl call homeassistant.reload_config_entry\`.
Most writes need an admin token; component writes need SSH
(\`hactl ctx set --ssh\`). Nothing hactl writes is backed up: keep files in Git
and review with \`hactl get\` and --dry-run.

Per-concept capabilities:

${capabilityTable()}

  hactl apply automation evening_lights --file auto.yaml
  hactl apply helper input_boolean.guest_mode --file guest.yaml --dry-run
  hactl apply area kitchen --file -
  hactl apply entity light.kitchen --file meta.yaml --if-hash 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
  hactl apply integration 01JGFNKZ2GMEHB2BFZ2FAEXAMPLE --delete --dry-run
  hactl apply component my_integration --dir ./my_integration`
  },
  parameters: {
    flags: {
      file: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Item as a YAML 1.2 or JSON mapping, or - for stdin',
        placeholder: 'path|-'
      },
      dir: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Component source directory to mirror (component only)',
        placeholder: 'path'
      },
      delete: { kind: 'boolean', optional: true, brief: 'Remove the item' },
      dryRun: {
        kind: 'boolean',
        optional: true,
        brief: 'Print the operation, hash, diff and issues without writing'
      },
      ifHash: {
        kind: 'parsed',
        parse: parseHash,
        optional: true,
        brief: 'Only write when the live hash still matches',
        placeholder: 'sha256'
      },
      allowUnknownRefs: {
        kind: 'boolean',
        optional: true,
        brief: 'Write even when a referenced id does not exist'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: `Item kind: ${applyKinds.join(', ')}`,
          placeholder: 'kind',
          parse: parseKind
        },
        { brief: 'Item id', placeholder: 'id', parse: String }
      ]
    }
  },
  async func(this: HactlContext, flags, kind, id) {
    await runApply(this, flags, kind, id);
  }
});
