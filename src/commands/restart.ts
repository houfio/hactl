import type { Command } from '@commander-js/extra-typings';
import { printJson, type HactlContext } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { parseDuration } from '../core/window.ts';
import { restart, defaultTimeout } from '../operations/restart.ts';

export function addRestartCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('restart')
    .summary('Restart Home Assistant and wait until it runs again')
    .configureHelp(
      page({
        notice: `Restarts the instance immediately. Requires an admin token. No --dry-run.`,
        examples: [`hactl restart`, `hactl restart --timeout 1m`],
        details: `Waits for the current WebSocket to close, then reconnects until HA reports RUNNING. Losing the connection before HA answers is normal. No SSH or Supervisor needed.

Output: { restarted: true, seconds, version }. Seconds measures the time from the call to the first RUNNING response.

A refused restart fails with ha_error. An expiring browser login is renewed while waiting. A token rejected after the call fails with unauthorized without further attempts; HA may still be starting. --timeout starts when the restart call is sent (default ${defaultTimeout}).`,
        recovery: 'On timeout check the last reported state and hactl logs before trying again.'
      })
    )
    .option(
      '--timeout <duration>',
      `Time to wait (positive whole number with s, m, h or d, default ${defaultTimeout})`,
      (input: string) => parseDuration('--timeout', input)
    )
    .action(async (flags) => {
      printJson(ctx, await restart(ctx, flags));
    });
}
