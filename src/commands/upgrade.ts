import { buildCommand } from '@stricli/core';
import { printJson, type HactlContext } from '../context.ts';
import { parseVersion, upgrade } from '../upgrade.ts';

export const upgradeCommand = buildCommand<{}, [string?], HactlContext>({
  docs: {
    brief: 'Replace this binary with the latest release, or with a specific version',
    fullDescription: `Replace this binary with the latest release, or with a specific version

Without a version, installs the latest release. Older versions can be installed too.
The download is checked against the SHA-256 digest GitHub publishes for it.
Only works on a release binary. Prints {"from", "to"}.
Update an npm install with \`npm install -g hactl@latest\` instead.

  hactl upgrade
  hactl upgrade 0.2.0`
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
