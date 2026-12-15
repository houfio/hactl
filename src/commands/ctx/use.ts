import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../cli/context.ts';
import { printJson } from '../../cli/context.ts';
import { contextNameParameter } from '../../cli/flags.ts';
import { page } from '../../cli/page.ts';
import { selectContext } from '../../operations/profiles.ts';

export const useCommand = buildCommand<{ readonly project?: boolean }, [string], HactlContext>({
  docs: {
    brief: 'Select a context globally or for this project',
    fullDescription: page({
      notice: `Changes local selection only. HACTL_CONTEXT still takes precedence.`,
      examples: [`hactl ctx use home`, `hactl ctx use home --project`],
      details: `Writes the global selection by default. --project writes ./.hactl.json, which applies
here and in subfolders unless a nearer .hactl.json overrides it. It leaves the global
selection and an invalid ./.hactl.json alone. A non-empty HACTL_CONTEXT overrides both
selection files for this process. Warns on standard error if either override keeps
another context active.

Prints the named context as JSON with its token status. "active" with its source and
path appears only if that context is active (see \`hactl ctx list --help\`). Replace
home with an existing context name.`
    })
  },
  parameters: {
    flags: {
      project: {
        kind: 'boolean',
        optional: true,
        brief: 'Write the selection to ./.hactl.json instead'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [contextNameParameter]
    }
  },
  async func(flags, name) {
    const { entry, selection } = await selectContext(this, flags, name);
    if (selection !== undefined && selection.name !== name) {
      this.process.stderr.write(
        selection.source === 'env'
          ? `warning: "${selection.name}" stays active because of HACTL_CONTEXT\n`
          : `warning: "${selection.name}" stays active here because of ${selection.path}\n`
      );
    }
    printJson(this, entry);
  }
});
