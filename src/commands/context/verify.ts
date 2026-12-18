import type { Command } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../../cli/context.ts';
import { page } from '../../cli/page.ts';
import { verifyContext } from '../../operations/verify.ts';

export function addContextVerifyCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('verify')
    .summary('Test HTTP, WebSocket and optional SSH for the active context')
    .configureHelp(
      page({
        examples: [`hactl context verify`],
        details: `Checks HTTP authentication without redirects, then WebSocket authentication. Only SSH profiles check the install type before WebSocket (hassio must be present for haos and absent for docker). Checks stop at the first failure. For install_mismatch, check the URL and install type with hactl context list before editing the profile.

SSH is tested only if configured. It needs a known host key, noninteractive login and a readable /config/.HA_VERSION. For docker, the SSH user must be able to inspect and execute commands in the running container.

Prints {"http": true, "websocket": true} as JSON, plus "ssh": true when SSH is
configured. \`hactl overview\` reports the instance's state.`
      })
    )
    .action(async () => {
      printJson(ctx, await verifyContext(ctx));
    });
}
