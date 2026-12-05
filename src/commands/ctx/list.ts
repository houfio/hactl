import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { loadContexts, requireContext } from '../../contexts.ts';
import { contextEntry, tokenState } from '../../entry.ts';
import { configFolder } from '../../paths.ts';
import { loadSelection, selectionSource } from '../../settings.ts';

export const listCommand = buildCommand<{}, [], HactlContext>({
  docs: {
    brief: 'List all contexts: their fields, token state, and which one is active and why',
    fullDescription: `List all contexts: their fields, token state, and which one is active and why

Prints an array of contexts, in the shape \`hactl ctx --help\` describes.`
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
