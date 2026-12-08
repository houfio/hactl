import { buildCommand } from '@stricli/core';
import { resolveActiveContext, type ActiveContext } from '../active.ts';
import { printJson, type HactlContext } from '../context.ts';
import {
  AdminRequiredError,
  HaCommandError,
  TimeoutError,
  UnreachableError,
  UsageError
} from '../errors.ts';
import { readHa } from '../ha.ts';
import type { Connect } from '../socket.ts';
import { openHa } from '../ws.ts';
import { adminHint } from './integration.ts';

const defaultTimeout = 300;
const connectTimeoutMs = 10_000;
const pollMs = 2_000;

interface RestartFlags {
  readonly timeout?: number;
}

function parseTimeout(input: string): number {
  const seconds = Number(input);
  if (input.trim() === '' || !Number.isFinite(seconds) || seconds <= 0) {
    throw new UsageError('--timeout must be a positive number of seconds');
  }
  return seconds;
}

/**
 * Calls homeassistant.restart, waits for that connection to be closed by HA — proof the old
 * process went away — then reconnects until `get_config` answers RUNNING. A call error before
 * the close is the refusal (an invalid configuration), so it fails at once. A locally timed-out
 * call is not a disconnect: HA may not have restarted at all, so a later RUNNING must not count.
 * Failures while polling are expected: HA is down, or up but not yet RUNNING.
 */
async function restartAndWait(
  connect: Connect,
  active: ActiveContext,
  seconds: number
): Promise<{ seconds: number; version: string }> {
  const { token } = active;
  const deadline = Date.now() + seconds * 1000;
  // Racing timers can outlive the command, so every delay is tracked and cleared.
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const delay = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(
        () => {
          timers.delete(timer);
          resolve();
        },
        Math.max(ms, 0)
      );
      timers.add(timer);
    });
  const timedOut = (last: string) =>
    new TimeoutError(
      `Home Assistant was not running again ${seconds} seconds after the restart call (last: ${last})`,
      'Check `hactl logs` for why it did not come back, or try a longer --timeout.'
    );
  try {
    const session = await openHa(connect, active);
    const sent = Date.now();
    try {
      const call = session.send('call_service', { domain: 'homeassistant', service: 'restart' });
      const closed = session.lost().then(
        () => 'open' as const,
        (error: unknown) => (error instanceof UnreachableError ? ('closed' as const) : error)
      );
      const outcome = await Promise.race([
        call.then(
          () => 'answered' as const,
          (error: unknown) => error
        ),
        closed
      ]);
      if (outcome instanceof HaCommandError) {
        throw outcome.haCode === 'unauthorized'
          ? new AdminRequiredError(
              'Home Assistant refused the restart: it needs an admin token',
              adminHint(active)
            )
          : outcome;
      }
      if (outcome === 'closed' || outcome instanceof UnreachableError) {
        // HA dropped the session — the old process is going away; start polling.
      } else if (outcome instanceof Error && !(outcome instanceof TimeoutError)) {
        throw outcome;
      } else if (
        (await Promise.race([closed, delay(deadline - Date.now()).then(() => 'expired')])) !==
        'closed'
      ) {
        throw timedOut('the connection never closed');
      }
    } finally {
      session.close();
    }

    let last = 'unreachable';
    /* eslint-disable no-await-in-loop -- Polling is sequential: connect, ask, wait, retry. */
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw timedOut(last);
      }
      try {
        const probe = await openHa(connect, active, Math.min(remaining, connectTimeoutMs));
        try {
          const config = await readHa(probe, token, 'coreConfig');
          if (config.state === 'RUNNING') {
            return { seconds: Math.round((Date.now() - sent) / 100) / 10, version: config.version };
          }
          last = config.state;
        } finally {
          probe.close();
        }
      } catch {
        last = 'unreachable';
      }
      await delay(Math.min(pollMs, deadline - Date.now()));
    }
    /* eslint-enable no-await-in-loop */
  } finally {
    timers.forEach(clearTimeout);
  }
}

export const restartCommand = buildCommand<RestartFlags, [], HactlContext>({
  docs: {
    brief: 'Restart Home Assistant and wait until it runs again',
    fullDescription: `Restart Home Assistant and wait until it runs again

Calls homeassistant.restart over the WebSocket API, waits for Home Assistant
to close the connection, then reconnects until get_config reports RUNNING. A
RUNNING answer before the original connection closed does not count, so a
reported restart is always a new process. The call may go unanswered — Home
Assistant can drop the connection first — which is normal. Needs an admin
token; no SSH or Supervisor.

Prints { "restarted": true, "seconds", "version" }: the seconds between the
restart call and the first RUNNING answer, and the running version.

A refused call, such as an invalid configuration, fails ha_error with Home
Assistant's message and keeps Home Assistant running. --timeout <seconds>
(default ${defaultTimeout}, a positive number) bounds the call, the disconnect
and the startup together; on expiry the command fails timeout naming what was
last observed — "unreachable", a startup state such as STARTING, or "the
connection never closed" — hinting at \`hactl logs\`. An invalid --timeout
fails usage_error before connecting.

  hactl restart
  hactl restart --timeout 60`
  },
  parameters: {
    flags: {
      timeout: {
        kind: 'parsed',
        parse: parseTimeout,
        optional: true,
        brief: `Seconds to wait for the restart to finish (positive number, default ${defaultTimeout})`,
        placeholder: 'seconds'
      }
    }
  },
  async func(this: HactlContext, flags) {
    const seconds = flags.timeout ?? defaultTimeout;
    const active = await resolveActiveContext(this);
    const result = await restartAndWait(this.connect, active, seconds);
    printJson(this, { restarted: true, ...result });
  }
});
