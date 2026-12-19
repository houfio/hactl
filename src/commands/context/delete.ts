import type { Command } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../../cli/context.ts';
import { page } from '../../cli/page.ts';
import { parseContextName } from '../../local/contexts.ts';
import { deleteContext } from '../../operations/profiles.ts';

export function addContextDeleteCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('delete')
    .summary('Delete a context and its stored token')
    .configureHelp(
      page({
        notice: `Deletes the local profile and its keychain token without confirmation.`,
        examples: [`hactl context delete lab`],
        details: `Use context logout first to revoke a browser session. Deletion never contacts HA.
Clears the global selection if it names this context.
Project .hactl.json files and HACTL_CONTEXT are unchanged and can still point to the
deleted context. An undefined name fails with context_not_found.

A missing or unsupported keychain tool deletes the context anyway (no token could
have been stored). Other keychain failures stop the command first. Prints the
context as JSON as it was before deletion (see \`hactl context list --help\`).`
      })
    )
    .argument('<name>', 'Context name', parseContextName)
    .action(async (name) => {
      printJson(ctx, await deleteContext(ctx, name));
    });
}
