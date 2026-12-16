import type { Command } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { checkConfig } from '../operations/check.ts';

export function registerCheck(parent: Command, ctx: HactlContext) {
  parent
    .command('check')
    .option('--strict', 'Fail with config_invalid on non-empty warnings')
    .summary('Validate the YAML configuration without applying it')
    .description(
      page({
        notice: `Read only. Requires the config integration and an admin token.`,
        examples: [`hactl check`, `hactl check --strict`],
        details: `Asks Home Assistant to check the YAML it would load on restart, includes,
packages and \`!secret\` included, not config entries or integration runtime
setup. Use \`hactl overview\` for runtime health. Nothing is reloaded or restarted. No answer within 60
seconds fails timeout. Only deployed files are checked, not a local candidate.
With --strict, any warning (even an unrelated one) fails config_invalid with
exit 1, warning text on stderr and empty stdout. A clean check cannot prove
runtime activation. Restore known-good source and check again before restarting.

On success, prints {"valid": true} as JSON, adding "warnings" as a string if
non-empty. An invalid configuration fails config_invalid with no output, the
error text on standard error. Only reload after success: hactl check && hactl call homeassistant.reload_all.
Reload one integration's YAML with its reload service, such as \`hactl call
automation.reload\`. For changes that require a restart, \`hactl call
homeassistant.restart\` sends one and \`hactl restart\` waits it out.`
      })
    )
    .action(async ({ strict }) => {
      printJson(ctx, await checkConfig(ctx, strict));
    });
}
