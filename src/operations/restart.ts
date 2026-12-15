import {
  AdminRequiredError,
  HaCommandError,
  TimeoutError,
  UnreachableError
} from '../core/errors.ts';
import { readHa, type ConnectionEnv } from '../ha/http.ts';
import type { Connect } from '../ha/socket.ts';
import { openHa } from '../ha/websocket.ts';
import { resolveActiveContext, type ActiveContext, adminHint } from '../local/active.ts';

export const defaultTimeout = 300;
const connectTimeoutMs = 10_000;
const pollMs = 2_000;

export interface RestartFlags {
  readonly timeout?: number;
}

/** RUNNING counts only after HA itself closed the call's connection; a local timeout is not that. */
async function restartAndWait(
  connect: Connect,
  active: ActiveContext,
  seconds: number
): Promise<{ seconds: number; version: string }> {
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
      if (outcome instanceof AdminRequiredError) {
        throw new AdminRequiredError(
          'Home Assistant refused the restart: it needs an admin token',
          adminHint(active)
        );
      }
      if (outcome instanceof HaCommandError) {
        throw outcome;
      }
      if (outcome === 'closed' || outcome instanceof UnreachableError) {
        // HA closed the session: the old process is stopping.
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
          const config = await readHa(probe, 'coreConfig');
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

export async function restart(deps: ConnectionEnv, flags: RestartFlags) {
  const seconds = flags.timeout ?? defaultTimeout;
  const active = await resolveActiveContext(deps);
  const result = await restartAndWait(deps.connect, active, seconds);
  return { restarted: true, ...result };
}
