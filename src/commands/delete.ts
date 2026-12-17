import type { Command } from '@commander-js/extra-typings';
import { runWrite } from '../apply/apply.ts';
import { deleteHelp, impactHelp } from '../cli/capabilities.ts';
import { printJson, type HactlContext } from '../cli/context.ts';
import { checkKindHelp, parseHash } from '../cli/flags.ts';
import { page } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { deletableKinds } from '../kinds/index.ts';

export function addDeleteCommand(parent: Command, ctx: HactlContext) {
  const group = parent
    .command('delete')
    .usage('<kind> <id> [options]')
    .option('--dry-run', 'Preview removal and print the live hash without writing')
    .option('--references', 'With --dry-run, inspect references to removed identities')
    .option('--if-hash <sha256>', 'Only remove when the live hash still matches', parseHash)
    .summary('Remove one Home Assistant item')
    .configureHelp(
      page({
        notice: 'Removes the live item without confirmation or backup. Preview first.',
        examples: [
          'hactl delete automation evening --dry-run --references',
          'hactl delete integration --help'
        ],
        details: `Use hactl delete <kind> --help for IDs and restrictions. Use apply for complete replacement. To drop a local file and its lock without removing the HA item, use sync forget. context delete removes a local profile, not an HA resource.

Preview returns operation, kind, id, live hash, diff and issues. Pass the preview hash to --if-hash to reject changes with conflict. Missing items fail with not_found without a guard. Success returns { operation: "delete", kind, id, verified: true } after checking absence. No restart is performed.

${impactHelp}`
      })
    );
  checkKindHelp(group, 'delete');
  group.action(() => {
    throw new UsageError('delete requires a supported kind', 'See hactl delete --help.');
  });
  for (const kind of deletableKinds) {
    const { name } = kind;
    const command = group
      .command(name)
      .summary(`Remove one ${name}`)
      .configureHelp(deleteHelp(kind));
    for (const option of group.options) command.addOption(option);
    command.argument('<id>', kind.get.idBrief).action(async (id) => {
      printJson(ctx, await runWrite(ctx, { ...group.opts(), delete: true }, name, id));
    });
  }
}
