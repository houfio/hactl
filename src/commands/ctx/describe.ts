import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { loadContexts, parseContextName, requireContext, resolveContext } from '../../contexts.ts';
import { configFolder } from '../../paths.ts';

export const describeCommand = buildCommand<{}, [string], HactlContext>({
  docs: { brief: 'Show a context with defaults resolved, and whether its token is stored' },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [{ brief: 'Context name', placeholder: 'name', parse: parseContextName }]
    }
  },
  async func(_flags, name) {
    const definition = requireContext(
      await loadContexts(configFolder(this.env, this.homedir)),
      name
    );
    const token = (await this.keychain.get(name)) === undefined ? 'missing' : 'set';
    printJson(this, { ...resolveContext(definition), token });
  }
});
