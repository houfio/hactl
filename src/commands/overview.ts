import type { Command } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { overview } from '../operations/overview.ts';

export function addOverviewCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('overview')
    .summary('Inspect health, integrations, repairs and pending updates')
    .configureHelp(
      page({
        examples: [`hactl overview`],
        details: `JSON: version, state and counts for entities with a state, devices, areas, floors, labels, services and pendingUpdates (update entities in state on).

domains: total per domain plus nonzero unavailable and unknown counts, sorted by domain.

unhealthyIntegrations: entries neither loaded nor manually disabled, sorted by ID. Fields: id, domain, title, state and reason when known.

repairs: non-ignored total and bySeverity counts when available. Missing severity counts as warning.

Denied, missing or unsupported integration and repair reads omit the corresponding section and add integrations or repairs to unavailable. Other errors stop the command. Try hactl get entity --state unavailable or hactl logs.`
      })
    )
    .action(async () => {
      printJson(ctx, await overview(ctx));
    });
}
