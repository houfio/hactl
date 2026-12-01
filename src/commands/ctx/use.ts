import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { loadContexts, parseContextName, requireContext } from '../../contexts.ts';
import { configFolder, globalSettingsPath } from '../../paths.ts';
import { describeSource, loadSettings, updateGlobalSettings } from '../../settings.ts';

export const useCommand = buildCommand<{}, [string], HactlContext>({
  docs: {
    brief:
      "Select a context globally (a project's .hactl.json or HACTL_CONTEXT still wins where set)"
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [{ brief: 'Context name', placeholder: 'name', parse: parseContextName }]
    }
  },
  async func(_flags, name) {
    const folder = configFolder(this.env, this.homedir);
    requireContext(await loadContexts(folder), name);
    await updateGlobalSettings(folder, { context: name });

    const effective = (await loadSettings(this, {})).context;
    if (effective.value !== name) {
      this.process.stderr.write(
        `warning: "${effective.value ?? ''}" stays active here because of ${describeSource('context', effective)}\n`
      );
    }
    printJson(this, { context: name, source: 'global', path: globalSettingsPath(folder) });
  }
});
