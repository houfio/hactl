import type { Command } from '@commander-js/extra-typings';
import { runWrite } from '../apply/apply.ts';
import { deleteHelp } from '../cli/capabilities.ts';
import { printJson, type HactlContext } from '../cli/context.ts';
import { checkKindHelp, parseHash } from '../cli/flags.ts';
import { page } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { writableKinds } from '../kinds/index.ts';

export function registerDelete(parent: Command, ctx: HactlContext) {
  const group = parent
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
  checkKindHelp(group, 'delete');
  group.action(() => {
    throw new UsageError('delete requires a supported kind', 'See hactl delete --help.');
  });
  for (const kind of writableKinds) {
    if (!kind.write.canDelete) continue;
    const { name } = kind;
    const command = group.command(name).summary(`Remove one ${name}`).description(deleteHelp(kind));
    for (const option of group.options) command.addOption(option);
    command
      .argument(
        '<id>',
        kind.withReader((get) => get.idBrief)
      )
      .action(async (id) => {
        printJson(ctx, await runWrite(ctx, { ...group.opts(), delete: true }, name, id));
      });
  }
}
