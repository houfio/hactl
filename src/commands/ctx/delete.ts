import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { loadContexts, requireContext, saveContexts } from '../../contexts.ts';
import { loadEntry } from '../../entry.ts';
import { NoKeychainError } from '../../keychain/index.ts';
import { configFolder } from '../../paths.ts';
import { clearGlobalContext } from '../../settings.ts';
import { contextNameParameter } from '../flags.ts';

export const deleteCommand = buildCommand<{}, [string], HactlContext>({
  docs: {
    brief: 'Delete a context, its token, and its global selection',
    fullDescription: `Delete a context, its token, and its global selection

Does not ask for confirmation. Prints the deleted context as it was.
A .hactl.json that names it is left as is.`
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [contextNameParameter]
    }
  },
  async func(_flags, name) {
    const folder = configFolder(this.env, this.homedir);
    const contexts = await loadContexts(folder);
    const entry = await loadEntry(this, requireContext(contexts, name));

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
    await clearGlobalContext(folder, name);
    printJson(this, entry);
  }
});
