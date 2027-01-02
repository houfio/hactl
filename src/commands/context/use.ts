import type { Command } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../../cli/context.ts';
import { page } from '../../cli/page.ts';
import { parseContextName } from '../../local/contexts.ts';
import { selectContext } from '../../operations/profiles.ts';

export function addContextUseCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('use')
    .summary('Select a context globally or for this project')
    .configureHelp(
      page({
        notice: `Changes local selection only. HACTL_CONTEXT still takes precedence.`,
        examples: [`hactl context use home`, `hactl context use home --project`],
        details: `Writes the global selection by default. --project writes ./.hactl.json, which applies
here and in subfolders unless a nearer .hactl.json overrides it. It leaves the global
selection and an invalid ./.hactl.json alone. A non-empty HACTL_CONTEXT overrides both
selection files for this process. Warns on standard error if either override keeps
another context active.

--project preserves workspace in the current file. A new project file does not
inherit a parent workspace. It refuses to move a sync
workspace to another context. See hactl sync --help.

Prints the named context as JSON with its effective "auth". "active" with its source and
path appears only if that context is active (see \`hactl context list --help\`). Replace
home with an existing context name.`
      })
    )
    .argument('<name>', 'Context name', parseContextName)
    .option('--project', 'Write the selection to ./.hactl.json instead')
    .action(async (name, flags) => {
      const { entry, selection } = await selectContext(ctx, flags, name);
      if (selection !== undefined && selection.name !== name) {
        ctx.process.stderr.write(
          selection.source === 'env'
            ? `warning: "${selection.name}" stays active because of HACTL_CONTEXT\n`
            : `warning: "${selection.name}" stays active here because of ${selection.path}\n`
        );
      }
      printJson(ctx, entry);
    });
}
