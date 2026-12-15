import { buildCommand } from '@stricli/core';
import { runApply, type ApplyFlags } from '../apply/apply.ts';
import { applyKindsTable, capabilityTable } from '../cli/capabilities.ts';
import { printJson, type HactlContext } from '../cli/context.ts';
import { UsageError } from '../core/errors.ts';
import { applyKinds, isApplyKind, type ApplyKind } from '../kinds/index.ts';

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

${applyKindsTable()}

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

Before the reference check, apply has Home Assistant validate an automation's
triggers, conditions and actions, or a script's sequence, without storing
anything. A problem fails the write with config_invalid naming the first of
them; no flag overrides it. --dry-run lists them in "errors" with paths in the
file's own keys. Other kinds, and the top-level keys HA cannot dry-validate,
fail only on the write itself, still with HA's message.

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
{ operation, kind, id, hash, diff, issues, errors }: operation is create,
update, delete or noop, hash the live hash (omitted when absent), diff the
changed paths with "live" and "local" values (added, changed and removed files
for a component; owned entities and device impact for an integration), issues
the unknown references, and errors the problems Home Assistant's validator
reports for an automation or script (omitted for other kinds), each
{ "path", "message" } with "path" in the file's own keys.

Special rules: editor configs cannot be created over a same-id YAML-defined
item; helpers and YAML-mode dashboards defined in YAML are read-only;
dashboard creates need "title" and a hyphen in the path, and the path must not
collide with a panel HA already serves; entity deletes only remove orphaned
entries; a component --delete is conflict while an integration entry uses the
domain. Reloading an integration is \`hactl call homeassistant.reload_config_entry\`.
Most writes need an admin token; component writes need SSH
(\`hactl ctx set --ssh\`). Nothing hactl writes is backed up: keep files in Git
and review with \`hactl get\` and --dry-run.

Per-kind capabilities:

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
        brief: 'Print the operation, hash, diff, issues and errors without writing'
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
    printJson(this, await runApply(this, flags, kind, id));
  }
});
