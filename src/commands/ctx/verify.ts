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
      details: `Checks that /api/config answers without a redirect and accepts the token, that the
install type matches (the hassio component for haos, its absence for docker, a
mismatch fails with install_mismatch), and that WebSocket authentication works. With
an SSH target it also checks noninteractive login with a known host key and a readable
/config/.HA_VERSION. For docker, inside a running container your SSH user may inspect.
Without an SSH target those checks are skipped. Checks stop at the first failure.

Prints {"http": true, "websocket": true} as JSON, plus "ssh": true when SSH is
configured. \`hactl overview\` reports the instance's state.`
    })
  },
  parameters: {},
  async func() {
    printJson(this, await verifyContext(this));
  }
});
