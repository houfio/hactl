import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../cli/context.ts';
import { printJson } from '../../cli/context.ts';
import { page } from '../../cli/page.ts';
import { verifyContext } from '../../operations/verify.ts';

export const verifyCommand = buildCommand<{}, [], HactlContext>({
  docs: {
    brief: 'Verify connections and install type for the active context',
    fullDescription: page({
      examples: [`hactl ctx verify`],
      details: `Checks HTTP authentication without redirects, install type (hassio must be present for haos and absent for docker), then WebSocket authentication. Checks stop at the first failure. For install_mismatch, check the URL and install type with hactl ctx list before editing the profile.

SSH is tested only if configured. It needs a known host key, noninteractive login and a readable /config/.HA_VERSION. For docker, the SSH user must be able to inspect and execute commands in the running container.

Prints {"http": true, "websocket": true} as JSON, plus "ssh": true when SSH is
configured. \`hactl overview\` reports the instance's state.`
    })
  },
  parameters: {},
  async func() {
    printJson(this, await verifyContext(this));
  }
});
