import type { Command } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../../cli/context.ts';
import { page } from '../../cli/page.ts';
import { listContexts } from '../../operations/profiles.ts';

export function addContextListCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('list')
    .summary('List contexts and show which one is active')
    .configureHelp(
      page({
        examples: [`hactl context list`],
        details: `Prints a JSON array in saved order, or [] if no contexts exist. Each entry has "name",
"url", "mode" ("read-only" or "read-write") and "auth".

"auth" reports the effective authentication source, not whether it works:
  "oauth"    Stored browser session
  "token"    Stored long-lived token
  "env"      HACTL_TOKEN overrides the stored credential for HACTL_CONTEXT
  "missing"  No credential available
  "unknown"  Could not read or interpret the stored credential

Listing never contacts HA or refreshes credentials. Run hactl context verify
to test the active connection. Optional "ssh" contains
"target", "install" (haos or docker) and, for docker only, "container".
The active entry adds "active" with "source" (env, project or global) and "path" if a
file selected it. A selection naming an undefined context fails with context_not_found.
\`hactl context --help\` explains how the active context is chosen.`
      })
    )
    .action(async () => {
      printJson(ctx, await listContexts(ctx));
    });
}
