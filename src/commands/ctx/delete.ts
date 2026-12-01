import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { loadContexts, parseContextName, requireContext, saveContexts } from '../../contexts.ts';
import { NoKeychainError } from '../../keychain/index.ts';
import { configFolder, globalSettingsPath } from '../../paths.ts';
import { loadSettingsFile, updateGlobalSettings } from '../../settings.ts';

export const deleteCommand = buildCommand<{}, [string], HactlContext>({
  docs: { brief: 'Delete a context, its token, and its global selection' },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [{ brief: 'Context name', placeholder: 'name', parse: parseContextName }]
    }
  },
  async func(_flags, name) {
    const folder = configFolder(this.env, this.homedir);
    const contexts = await loadContexts(folder);
    requireContext(contexts, name);

    try {
      await this.keychain.delete(name);
    } catch (exc) {
      // Without a keychain, hactl cannot have stored a token for this context.
      if (!(exc instanceof NoKeychainError)) {
        throw exc;
      }
    }
    await saveContexts(
      folder,
      contexts.filter((definition) => definition.name !== name)
    );
    if ((await loadSettingsFile(globalSettingsPath(folder)))?.context === name) {
      await updateGlobalSettings(folder, { context: undefined });
    }
    printJson(this, { deleted: name });
  }
});
