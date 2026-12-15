import { buildCommand } from '@stricli/core';
import { printJson, type HactlContext } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { upgrade, parseVersion } from '../operations/upgrade.ts';

export const upgradeCommand = buildCommand<{}, [string?], HactlContext>({
  docs: {
    brief: 'Upgrade hactl to the latest or a given release',
    fullDescription: page({
      notice: `Replaces the local standalone binary. No Home Assistant connection required.`,
      examples: [`hactl upgrade`, `hactl upgrade 0.9.0`],
      details: `Without a version, installs the latest release. A version like 0.9.0 or v0.9.0
installs that release, older ones included (three numeric components). An
already-installed release replaces nothing. A downloaded binary must match
GitHub's SHA-256 digest and report the expected version before replacing the
current binary.

A non-binary install fails with not_a_binary. If the directory is not writable (upgrade_not_writable), reinstall in a directory you own. The GitHub lookup times out after 10 seconds and the download
after 5 minutes. On success prints {"from", "to"} as JSON version strings, even
when equal. Update an npm install with \`npm install -g hactl@latest\` instead.`
    })
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'Release version, with or without a leading v',
          placeholder: 'version',
          parse: parseVersion,
          optional: true
        }
      ]
    }
  },
  async func(_flags, version) {
    printJson(this, await upgrade(this, version));
  }
});
