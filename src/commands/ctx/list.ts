import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { loadContexts, requireContext } from '../../contexts.ts';
import { activeState, contextEntry, tokenState } from '../../entry.ts';
import { configFolder } from '../../paths.ts';
import { describeSource, loadSettings } from '../../settings.ts';
import { contextFlag } from '../flags.ts';

export const listCommand = buildCommand<{ readonly context?: string }, [], HactlContext>({
  docs: { brief: 'List all contexts: their fields, token state, and which one is active and why' },
  parameters: { flags: { context: contextFlag } },
  async func(flags) {
    const contexts = await loadContexts(configFolder(this.env, this.homedir));
    const selected = (await loadSettings(this, { context: flags.context })).context;
    if (selected.value !== undefined) {
      requireContext(contexts, selected.value, describeSource('context', selected));
    }
    const entries = await Promise.all(
      contexts.map(async (definition) =>
        contextEntry(definition, {
          token: await tokenState(this.keychain, definition.name),
          active: activeState(selected, definition.name)
        })
      )
    );
    printJson(this, entries);
  }
});
