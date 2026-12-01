import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { loadContexts, requireContext } from '../../contexts.ts';
import { definedNamesHint, NoContextError } from '../../errors.ts';
import { configFolder } from '../../paths.ts';
import { describeSource, loadSettings } from '../../settings.ts';
import { contextFlag } from '../flags.ts';

export const currentCommand = buildCommand<{ readonly context?: string }, [], HactlContext>({
  docs: { brief: 'Show the active context and where it was selected' },
  parameters: { flags: { context: contextFlag } },
  async func(flags) {
    const contexts = await loadContexts(configFolder(this.env, this.homedir));
    const selected = (await loadSettings(this, { context: flags.context })).context;
    if (selected.value === undefined) {
      throw new NoContextError(
        'no context is selected',
        `Run \`hactl ctx use <name>\` to select one. ${definedNamesHint(contexts.map((c) => c.name))}`
      );
    }
    requireContext(contexts, selected.value, describeSource('context', selected));
    printJson(this, {
      context: selected.value,
      source: selected.source,
      ...(selected.path === undefined ? {} : { path: selected.path })
    });
  }
});
