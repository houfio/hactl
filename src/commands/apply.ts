import { buildCommand } from '@stricli/core';
import { runApply, type ApplyFlags } from '../apply/apply.ts';
import { capabilityTable } from '../cli/capabilities.ts';
import { printJson, type HactlContext } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { applyKinds, isApplyKind, targetId, writableKind, type ApplyKind } from '../kinds/index.ts';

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

export const applyCommand = buildCommand<ApplyFlags, [ApplyKind, string?], HactlContext>({
  docs: {
    brief: 'Create, update or delete one Home Assistant item',
    fullDescription:
      page({
        notice: 'Most writes require an admin token. No automatic backup. Preview before writing.',
        examples: [
          'hactl apply automation evening --file item.yaml --dry-run',
          'hactl apply entity --help'
        ],
        details: `Use hactl apply <kind> --help for accepted fields, an example and write rules.

Input: choose exactly one of --file (YAML 1.2 or JSON mapping; - reads stdin), --dir (mirror a component over SSH, removing omitted files) or --delete. Invalid combinations, duplicate keys, custom tags, non-JSON values, oversized or deeply nested files fail with usage_error before connecting.

Preview: JSON with operation, kind, id, diff and issues. Only validated inputs include "errors". Operations are create, update, delete or noop. The live hash is absent for new items. Diff shows live and local paths, file changes or deletion impact.

Checks: HA validates automation triggers, conditions and actions and script sequences. The preview lists errors with paths and messages for these kinds. A rejected config blocks writing with config_invalid. Other fields may fail only when written.

Unknown literal references appear in issues and block writes with not_found unless --allow-unknown-refs is given. Templates and entity keywords all and none are skipped.

Guard: pass the preview hash to --if-hash. A missing or changed target blocks a change with conflict. It does not guard no-ops or prevent edits between the read and write. Hashes use SHA-256 of canonical file JSON or the sorted component manifest.

Replacement: like sync push, --file describes all managed settings. Omitted optional fields reset, not merge. Export first with hactl get <plural> <id> --config, then edit and preview.

Result: { operation, kind, id, hash, verified: true }. Equal input writes nothing. Changes are read back; mismatches fail with ha_error. Deletes omit hash. Component changes add restartRequired; integration deletion adds requireRestart. Neither restarts HA.`
      }) +
      '\n\n' +
      capabilityTable()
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
        {
          brief: 'Required except for singleton kinds',
          placeholder: 'id',
          parse: String,
          optional: true
        }
      ]
    }
  },
  async func(this: HactlContext, flags, kind, id) {
    printJson(this, await runApply(this, flags, kind, targetId(writableKind(kind), id)));
  }
});
