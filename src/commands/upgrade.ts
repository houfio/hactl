import { buildCommand } from '@stricli/core';
import { printJson, type HactlContext } from '../context.ts';
import { parseVersion, upgrade } from '../upgrade.ts';

export const upgradeCommand = buildCommand<{}, [string?], HactlContext>({
  docs: {
    brief: 'Replace this binary with the latest release, or with a specific version',
    fullDescription: `Replace this binary with the latest release, or with a specific version

Without a version, installs the latest release. Give a version like 0.9.0 or v0.9.0 to
install that release, including older versions. If it is already installed, nothing is
replaced. A downloaded binary must match GitHub's SHA-256 digest and report the expected
version before it replaces the current binary.
Only works on a release binary and requires write access to its directory. Does not use a
Home Assistant context. Prints {"from", "to"}, even when the versions are the same.
Update an npm install with \`npm install -g hactl@latest\` instead.

  hactl upgrade
  hactl upgrade 0.9.0`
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
