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
    brief: 'Delete a context and its stored token',
    fullDescription: `Delete a context and its stored token

Does not ask for confirmation. Clears the global selection if it names this context.
Project .hactl.json files and HACTL_CONTEXT are unchanged and can still point to the
deleted context. An undefined name fails with context_not_found.

A missing or unsupported keychain tool deletes the context anyway (no token could
have been stored). Other keychain failures stop the command first. Prints the
context as JSON as it was before deletion (see \`hactl ctx list --help\`).`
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
