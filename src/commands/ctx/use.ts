import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { loadContexts, requireContext } from '../../contexts.ts';
import { contextEntry, tokenState } from '../../entry.ts';
import { configFolder } from '../../paths.ts';
import { loadSelection, setGlobalContext } from '../../settings.ts';
import { contextNameParameter } from '../flags.ts';

export const useCommand = buildCommand<{}, [string], HactlContext>({
  docs: {
    brief: "Select a context globally (a project's .hactl.json still wins where it sets one)"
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
    await setGlobalContext(folder, name);

    const selection = await loadSelection(this);
    if (selection !== undefined && selection.name !== name) {
      this.process.stderr.write(
        `warning: "${selection.name}" stays active here because of ${selection.path}\n`
      );
    }
    printJson(
      this,
      contextEntry(definition, {
        token: await tokenState(this.keychain, name),
        selection
      })
    );
  }
});
