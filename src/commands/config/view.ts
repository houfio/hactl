import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { loadSettings, settingKeys } from '../../settings.ts';
import { contextFlag } from '../flags.ts';

export const viewCommand = buildCommand<{ readonly context?: string }, [], HactlContext>({
  docs: { brief: "Show each setting's effective value and where it came from" },
  parameters: { flags: { context: contextFlag } },
  async func(flags) {
    const settings = await loadSettings(this, { context: flags.context });
    printJson(
      this,
      Object.fromEntries(
        settingKeys.map((key) => {
          const { value, source, path } = settings[key];
          return [key, { value: value ?? null, source, ...(path === undefined ? {} : { path }) }];
        })
      )
    );
  }
});
