import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../cli/context.ts';
import { printJson } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { checkConfig } from '../operations/check.ts';

export const checkCommand = buildCommand<{}, [], HactlContext>({
  docs: {
    brief: 'Validate the YAML configuration without applying it',
    fullDescription: page({
      notice: `Read only. Requires the config integration and an admin token.`,
      examples: [`hactl check`],
      details: `Asks Home Assistant to check the YAML it would load on restart, includes,
packages and \`!secret\` included, not config entries or integration runtime
setup. Use \`hactl overview\` for runtime health. Nothing is reloaded or restarted. No answer within 60
seconds fails timeout.

On success, prints {"valid": true} as JSON, adding "warnings" as a string if
non-empty. An invalid configuration fails config_invalid with no output, the
error text on standard error. Only reload after success: hactl check && hactl call homeassistant.reload_all.
Reload one integration's YAML with its reload service, such as \`hactl call
automation.reload\`. For changes that require a restart, \`hactl call
homeassistant.restart\` sends one and \`hactl restart\` waits it out.`
    })
  },
  parameters: {},
  async func() {
    printJson(this, await checkConfig(this));
  }
});
