import type { Command } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../../cli/context.ts';
import { page } from '../../cli/page.ts';
import { listContexts } from '../../operations/profiles.ts';

export function registerContextList(parent: Command, ctx: HactlContext) {
  parent
    .command('list')
    .summary('List contexts and show which one is active')
    .configureHelp(
      page({
        examples: [`hactl ctx list`],
        details: `Prints a JSON array in saved order, or [] if no contexts exist. Each entry has "name",
"url", "install" and "token" ("set", "missing", "unknown" or "env"), plus "ssh" if set.
The active entry adds "active" with "source" (env, project or global) and "path" if a
file selected it. A selection naming an undefined context fails with context_not_found.
\`hactl ctx --help\` explains how the active context is chosen.`
      })
    )
    .action(async () => {
      printJson(ctx, await listContexts(ctx));
    });
}
