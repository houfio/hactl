import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { loadContexts, requireContext } from '../../contexts.ts';
import { activeState, contextEntry, tokenState } from '../../entry.ts';
import { configFolder } from '../../paths.ts';
import { describeSource, loadSettings, updateGlobalSettings } from '../../settings.ts';
import { contextNameParameter } from '../flags.ts';

export const useCommand = buildCommand<{}, [string], HactlContext>({
  docs: {
    brief:
      "Select a context globally (a project's .hactl.json or HACTL_CONTEXT still wins where set)"
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [contextNameParameter]
    }
  },
  async func(_flags, name) {
    const folder = configFolder(this.env, this.homedir);
    const definition = requireContext(await loadContexts(folder), name);
    await updateGlobalSettings(folder, { context: name });

    const selected = (await loadSettings(this, {})).context;
    if (selected.value !== name) {
      this.process.stderr.write(
        `warning: "${selected.value ?? ''}" stays active here because of ${describeSource('context', selected)}\n`
      );
    }
    printJson(
      this,
      contextEntry(definition, {
        token: await tokenState(this.keychain, name),
        active: activeState(selected, name)
      })
    );
  }
});
