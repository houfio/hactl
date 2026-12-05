import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { loadContexts, requireContext } from '../../contexts.ts';
import { contextEntry, tokenState } from '../../entry.ts';
import { configFolder } from '../../paths.ts';
import { loadSelection, selectionSource } from '../../settings.ts';

export const listCommand = buildCommand<{}, [], HactlContext>({
  docs: {
    brief: 'List contexts and show which one is active',
    fullDescription: `List contexts and show which one is active

Prints a JSON array in saved order, or [] if no contexts exist. Each entry has "name",
"url", "install" and "token" ("set", "missing", "unknown" or "env"), plus "ssh" if set.
The active entry adds "active" with "source" (env, project or global) and "path" if a file
selected it. A selection that names an undefined context fails with context_not_found.
See \`hactl ctx --help\` for how the active context is chosen.`
  },
  parameters: {},
  async func() {
    const contexts = await loadContexts(configFolder(this.env, this.homedir));
    const selection = await loadSelection(this);
    if (selection !== undefined) {
      requireContext(contexts, selection.name, selectionSource(selection));
    }
    const entries = await Promise.all(
      contexts.map(async (definition) =>
        contextEntry(definition, {
          token: await tokenState(this.keychain, this.env, definition.name),
          selection
        })
      )
    );
    printJson(this, entries);
  }
});
