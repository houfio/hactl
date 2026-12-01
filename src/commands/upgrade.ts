import { buildCommand } from '@stricli/core';
import { printJson, type HactlContext } from '../context.ts';
import { parseVersion, upgrade } from '../upgrade.ts';

export const upgradeCommand = buildCommand<{}, [string?], HactlContext>({
  docs: {
    brief: 'Replace this binary with the latest release, or with a specific version'
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        { brief: 'Version to install', placeholder: 'version', parse: parseVersion, optional: true }
      ]
    }
  },
  async func(_flags, version) {
    printJson(this, await upgrade(this, version));
  }
});
