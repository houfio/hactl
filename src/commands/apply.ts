import type { Command } from '@commander-js/extra-typings';
import { runApply } from '../apply/apply.ts';
import { applyHelp, capabilityTable, deleteHelp } from '../cli/capabilities.ts';
import { printJson, type HactlContext } from '../cli/context.ts';
import { checkKindHelp } from '../cli/flags.ts';
import { page } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { writableKinds } from '../kinds/index.ts';

/** Parses an --if-hash value: the 64-digit hex SHA-256 a dry run or get printed, lowercased. */
function parseHash(input: string): string {
  if (!/^[a-f0-9]{64}$/i.test(input)) {
    throw new UsageError('--if-hash must be a 64-digit hexadecimal SHA-256 hash');
  }
  return input.toLowerCase();
}

export function apply(parent: Command, ctx: HactlContext) {
  const group = parent
    .command('apply')
    .usage('<kind> [id] [options]')
    .option('--dry-run', 'Print the operation, hash, diff, issues and errors without writing')
    .option('--if-hash <sha256>', 'Only write when the live hash still matches', parseHash)
    .option('--file <path|->', 'Item as a YAML 1.2 or JSON mapping, or - for stdin')
    .option('--dir <path>', 'Component source directory to mirror')
    .option('--allow-unknown-refs', 'Write even when a referenced id does not exist')
    .summary('Create or update one Home Assistant item')
    .description(
      page({
        notice: 'Most writes require an admin token. No automatic backup. Preview before writing.',
        examples: [
          'hactl apply automation evening --file item.yaml --dry-run',
          'hactl apply entity --help'
        ],
        details: `Use hactl apply <kind> --help for accepted fields, an example and write rules.

Input: use --file (YAML 1.2 or JSON mapping; - reads stdin) or --dir (mirror a component over SSH, removing omitted files). Invalid combinations, duplicate keys, custom tags, non-JSON values, oversized or deeply nested files fail with usage_error before connecting.

Preview: JSON with operation, kind, id, diff and issues. Only validated inputs include "errors". Operations are create, update or noop. The live hash is absent for new items. Diff shows live and local paths or file changes.

Checks: HA validates automation triggers, conditions and actions and script sequences. The preview lists errors with paths and messages for these kinds. A rejected config blocks writing with config_invalid. Other fields may fail only when written.

Unknown literal references appear in issues and block writes with not_found unless --allow-unknown-refs is given. Templates and entity keywords all and none are skipped.

Guard: pass the preview hash to --if-hash. A missing or changed target blocks a change with conflict. It does not guard no-ops or prevent edits between the read and write. Hashes use SHA-256 of canonical file JSON or the sorted component manifest.

Replacement: like sync push, --file describes all managed settings. Omitted optional fields reset, not merge. Export first with hactl get <plural> <id> --config, then edit and preview.

Result: { operation, kind, id, hash, verified: true }. Equal input writes nothing. Changes are read back; mismatches fail with ha_error. Component changes add restartRequired without restarting HA.

Removal: use hactl delete <kind> <id> --dry-run to preview removal from HA. Use sync forget to drop a local file and lock entry without changing HA.`
      }) +
        '\n\n' +
        capabilityTable()
    );
  checkKindHelp(group, 'apply');
  group.action(() => {
    throw new UsageError('apply requires a kind', 'See hactl apply --help.');
  });
  const removal = parent
    .command('delete')
    .usage('<kind> <id> [options]')
    .option('--dry-run', 'Preview removal and print the live hash without writing')
    .option('--if-hash <sha256>', 'Only remove when the live hash still matches', parseHash)
    .summary('Remove one Home Assistant item')
    .description(
      page({
        notice: 'Removes the live item without confirmation or backup. Preview first.',
        examples: ['hactl delete automation evening --dry-run', 'hactl delete integration --help'],
        details: `Use hactl delete <kind> --help for IDs and restrictions. Use apply for complete replacement. To drop a local file and its lock without removing the HA item, use sync forget. ctx delete removes a local profile, not an HA resource.

Preview returns operation, kind, id, live hash, diff and issues. Pass the preview hash to --if-hash to reject changes with conflict. Missing items fail with not_found without a guard. Success returns { operation: "delete", kind, id, verified: true } after checking absence. No restart is performed.`
      })
    );
  checkKindHelp(removal, 'delete');
  removal.action(() => {
    throw new UsageError('delete requires a supported kind', 'See hactl delete --help.');
  });
  for (const kind of writableKinds) {
    const { name, write, singleton } = kind;
    if (write.canDelete) {
      const command = removal
        .command(name)
        .summary(`Remove one ${name}`)
        .description(deleteHelp(kind));
      for (const option of removal.options) command.addOption(option);
      command
        .argument(
          '<id>',
          kind.withReader((get) => get.idBrief)
        )
        .action(async (id) => {
          printJson(ctx, await runApply(ctx, { ...removal.opts(), delete: true }, name, id));
        });
    }
    if (!('prepare' in write)) continue;
    const { brief, fullDescription } = applyHelp({ ...kind, write });
    const command = group.command(name).summary(brief).description(fullDescription);
    // The parent parses flags on either side of the kind; show only relevant options here.
    for (const option of group.options) {
      const key = option.attributeName();
      if (
        key === 'dryRun' ||
        key === 'ifHash' ||
        key === write.input.type ||
        key === 'allowUnknownRefs'
      )
        command.addOption(option);
    }
    async function execute(id: string) {
      printJson(ctx, await runApply(ctx, group.opts(), name, id));
    }
    if (singleton) command.action(() => execute(singleton.id));
    else command.argument('<id>', 'Item ID').action(execute);
  }
}
