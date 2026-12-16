import type { Command } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { initPackages } from '../kinds/package.ts';
import { resolveActiveContext } from '../local/active.ts';

export function registerInit(parent: Command, ctx: HactlContext) {
  parent
    .command('init')
    .summary('Set up Home Assistant configuration')
    .command('packages')
    .summary('Enable YAML packages over SSH')
    .description(
      page({
        notice: 'Without --dry-run this can edit configuration.yaml and create packages/ over SSH.',
        examples: ['hactl init packages --dry-run', 'hactl init packages', 'hactl check --strict'],
        details: `Adds packages: !include_dir_named packages under homeassistant when missing. Review existing files first: every package will load on activation. Refuses incompatible includes, links and ambiguous layouts. Never checks, reloads or restarts HA.

JSON: operation (init or noop), createDirectory and addInclude. Preview and noop write nothing. Changes add verified and restartRequired. A configuration edit adds backup, the config-relative path to a private copy of the original. Protect it like configuration.yaml.

Use hactl get packages to inspect files. Run hactl check --strict before a separate hactl restart. If setup fails, inspect the files and any configuration.yaml.hactl-backup-* over SSH. Restore only after reviewing intervening changes, then check again.`
      })
    )
    .option('--dry-run', 'Preview setup without creating files or directories')
    .action(async ({ dryRun }) => {
      const active = await resolveActiveContext(ctx);
      printJson(ctx, await initPackages({ context: ctx, active }, dryRun === true));
    });
}
