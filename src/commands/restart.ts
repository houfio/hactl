import type { Command } from '@commander-js/extra-typings';
import { printJson, type HactlContext } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { restart, defaultTimeout } from '../operations/restart.ts';

function parseTimeout(input: string): number {
  const seconds = Number(input);
  if (input.trim() === '' || !Number.isFinite(seconds) || seconds <= 0) {
    throw new UsageError('--timeout must be a positive number of seconds');
  }
  return seconds;
}

export function registerRestart(parent: Command, ctx: HactlContext) {
  parent
    .command('restart')
    .summary('Restart Home Assistant and wait until it runs again')
    .description(
      page({
        notice: `Restarts the instance immediately. Requires an admin token. No --dry-run.`,
        examples: [`hactl restart`, `hactl restart --timeout 60`],
        details: `Waits for the current WebSocket to close, then reconnects until HA reports RUNNING. Losing the connection before HA answers is normal. No SSH or Supervisor needed.

Output: { restarted: true, seconds, version }. Seconds measures the time from the call to the first RUNNING response.

A refused restart fails with ha_error. --timeout starts when the restart call is sent (default ${defaultTimeout} seconds). On timeout check the last reported state and hactl logs before trying again.`
      })
    )
    .option(
      '--timeout <seconds>',
      `Seconds to wait for the restart to finish (positive number, default ${defaultTimeout})`,
      parseTimeout
    )
    .action(async (flags) => {
      printJson(ctx, await restart(ctx, flags));
    });
}
