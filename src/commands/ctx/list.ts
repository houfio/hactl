import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { loadContexts, resolveContext } from '../../contexts.ts';
import { configFolder } from '../../paths.ts';
import { loadSettings } from '../../settings.ts';
import { contextFlag } from '../flags.ts';

export const listCommand = buildCommand<{ readonly context?: string }, [], HactlContext>({
  docs: { brief: 'List all contexts, marking the one active in this folder' },
  parameters: { flags: { context: contextFlag } },
  async func(flags) {
    const contexts = await loadContexts(configFolder(this.env, this.homedir));
    const active = (await loadSettings(this, { context: flags.context })).context.value;
    printJson(
      this,
      contexts.map((definition) =>
        Object.assign(resolveContext(definition), { active: definition.name === active })
      )
    );
  }
});
