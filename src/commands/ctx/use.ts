import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { loadContexts, requireContext } from '../../contexts.ts';
import { contextEntry, tokenState } from '../../entry.ts';
import { configFolder, globalSettingsPath } from '../../paths.ts';
import { loadSelection, setGlobalContext, setProjectContext } from '../../settings.ts';
import { contextNameParameter } from '../flags.ts';

export const useCommand = buildCommand<{ readonly project?: boolean }, [string], HactlContext>({
  docs: {
    brief:
      "Select a context globally (a project's .hactl.json or HACTL_CONTEXT still wins where it sets one)",
    fullDescription: `Select a context globally (a project's .hactl.json or HACTL_CONTEXT still wins where it sets one)

With --project it writes ./.hactl.json, which applies here and in subfolders unless a
nearer .hactl.json overrides it. This does not change the global selection.
A non-empty HACTL_CONTEXT overrides both selection files for this process.
Warns on standard error if a project file or HACTL_CONTEXT keeps another context active.
Prints the named context as JSON, even if another one stays active.

  hactl ctx use home
  hactl ctx use home --project`
  },
  parameters: {
    flags: {
      project: {
        kind: 'boolean',
        optional: true,
        brief: 'Select it for this folder instead, in ./.hactl.json'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [contextNameParameter]
    }
  },
  async func(flags, name) {
    const folder = configFolder(this.env, this.homedir);
    const definition = requireContext(await loadContexts(folder), name);
    let selection;
    if (flags.project === true) {
      selection = await setProjectContext(this, name);
    } else {
      selection = await loadSelection(this, {
        name,
        source: 'global',
        path: globalSettingsPath(folder)
      });
      await setGlobalContext(folder, name);
    }
    if (selection !== undefined && selection.name !== name) {
      this.process.stderr.write(
        selection.source === 'env'
          ? `warning: "${selection.name}" stays active because of HACTL_CONTEXT\n`
          : `warning: "${selection.name}" stays active here because of ${selection.path}\n`
      );
    }
    printJson(
      this,
      contextEntry(definition, {
        token: await tokenState(this.keychain, this.env, name),
        selection
      })
    );
  }
});
