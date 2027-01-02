import type { Command } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { checkConfig } from '../operations/check.ts';
import { checkWorkspace } from '../sync/check.ts';

export function addCheckCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('check')
    .option('--strict', 'Fail with config_invalid on warnings or missing references')
    .option('--references', 'Also check literal references in the selected configuration')
    .option(
      '--workspace',
      'Validate all managed local files and planned removals instead of deployed YAML'
    )
    .summary('Check deployed YAML, workspace files and references')
    .configureHelp(
      page({
        notice: `Read only. Deployed checks require the config integration and an admin token.`,
        examples: [
          `hactl check`,
          `hactl check --strict`,
          `hactl check --references --strict`,
          `hactl check --workspace --references --strict`
        ],
        details: `--workspace checks every managed document including unchanged files and
locked removals using push preflight, without writing files or HA. Uses the
same workspace and HA access as sync push (admin for stored configurations,
SSH for packages and components). --references checks intended creates and
deletes against live targets. Template evidence is advisory; use hactl related
with --workspace. Energy references are also checked on writes.
Structured package references are checked here, not on writes. Explicit package providers can defer a missing
target until activation. Display names are not evidence of an entity ID.
Editor checks require automation triggers and actions or a script sequence
unless supplied by a blueprint. HA validates blocks, not the full runtime.

Workspace JSON: {valid, checked, issues, deferred}. checked counts candidates;
issues give kind, id, file, path ($ for root), severity, code, message and
applicable target {kind, id}. Deferred checks give location, check, reason and applicable
target, not a pass. With --references, entity_registration means an earlier
creation could register a missing entity in that domain. Only sync push can
check its exact ID after creation. A direct script action uses the editor ID.
Completed reports exit 0; valid means no errors in requested checks. --strict
fails config_invalid with issue locations on stderr and empty stdout. Deferred
activation alone does not fail. Required read failures abort either mode.

Without --workspace: asks Home Assistant to check the YAML it would load on restart, includes,
packages and \`!secret\` included, not config entries or integration runtime
setup. Use \`hactl overview\` for runtime health. Nothing is reloaded or restarted. No answer within 60
seconds fails timeout. Only deployed files are checked, not a local candidate.
With --strict, any warning (even an unrelated one) fails config_invalid with
exit 1, warning text on stderr and empty stdout. HA only finds new components when
it starts, so a package that uses one gives a warning until then: check without
--strict, restart and check again. A clean check cannot prove
runtime activation. Restore known-good source and check again before restarting.

--references scans listed stored automations, scripts, scenes and named storage
dashboard bodies after the YAML check. No SSH, template evaluation or YAML-only
reference scan. Adds issues: [{kind,id,path,target:{kind,id}}] for missing
literal targets. An unavailable entity is not missing. "valid" describes YAML
only. --strict fails on issues; failed reads never return partial results.

Dashboard statistic and statistics-graph cards accept live entities or Recorder
statistics, even without recent samples. Check external IDs with hactl get
statistic. A failed metadata read aborts the scan rather than reporting missing
IDs.

On success, prints {"valid": true} as JSON, adding "warnings" as a string if
non-empty. An invalid configuration fails config_invalid with no output, the
error text on standard error. Only reload after success: hactl check && hactl call homeassistant.reload_all.
Reload one integration's YAML with its reload service, such as \`hactl call
automation.reload\`. For changes that require a restart, \`hactl call
homeassistant.restart\` sends one and \`hactl restart\` waits it out.`
      })
    )
    .action(async (flags) => {
      printJson(
        ctx,
        flags.workspace
          ? await checkWorkspace(ctx, flags)
          : await checkConfig(ctx, flags.strict, flags.references)
      );
    });
}
