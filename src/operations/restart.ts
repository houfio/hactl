import {
  AdminRequiredError,
  HaCommandError,
  HactlError,
  HaError,
  TimeoutError,
  UnreachableError
} from '../core/errors.ts';
import { parseDuration, startDurationTimer } from '../core/window.ts';
import { readHa, type ConnectionEnv } from '../ha/http.ts';
import { openHa, openHaUnlessClosed } from '../ha/websocket.ts';
import {
  adminHint,
  renewActiveContext,
  resolveActiveContext,
  type ActiveContext
} from '../local/active.ts';

export const defaultTimeout = '5m';
const pollMs = 2_000;

export interface RestartFlags {
  readonly timeout?: bigint;
}

/** Opens a probe, or gives null while HA is not back; a failure waiting cannot fix is thrown. */
async function openProbe(deps: ConnectionEnv, active: ActiveContext, deadline: Promise<void>) {
  try {
    const renewed = await Promise.race([renewActiveContext(deps, active), deadline]);
    return renewed && (await openHaUnlessClosed(deps.connect, renewed, deadline));
  } catch (error) {
    if (
      error instanceof UnreachableError ||
      error instanceof TimeoutError ||
      error instanceof HaError
    )
      return null;
    if (error instanceof HactlError)
      error.message = `the restart call was sent, but waiting for Home Assistant failed: ${error.message}`;
    throw error;
  }
}

/** RUNNING counts only after HA itself closed the call's connection; a local timeout is not that. */
async function restartAndWait(
  deps: ConnectionEnv,
  active: ActiveContext,
  timeout: bigint
): Promise<{ seconds: number; version: string }> {
  const session = await openHa(deps.connect, active);
  const sent = performance.now();
  const deadline = Promise.withResolvers<void>();
  const cancel = startDurationTimer(timeout, deadline.resolve);
  let poll: ReturnType<typeof setTimeout> | undefined;
  const timedOut = (last: string) =>
    new TimeoutError(
      `Home Assistant was not running again ${timeout / 1000n} seconds after the restart call (last: ${last})`,
      'Check `hactl logs` for why it did not come back, or try a longer --timeout.'
    );
  try {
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
        closed,
        deadline.promise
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
      } else if ((await Promise.race([closed, deadline.promise])) !== 'closed') {
        throw timedOut('the connection never closed');
      }
    } finally {
      session.close();
    }

    let last = 'unreachable';
    /* eslint-disable no-await-in-loop -- Polling is sequential: connect, ask, wait, retry. */
    for (;;) {
      const probe = await openProbe(deps, active, deadline.promise);
      if (probe === undefined) throw timedOut(last);
      if (probe) {
        try {
          const config = await Promise.race([
            readHa(probe, 'coreConfig').catch(() => null),
            deadline.promise
          ]);
          if (config === undefined) throw timedOut(last);
          if (config?.state === 'RUNNING') {
            return {
              seconds: Math.round((performance.now() - sent) / 100) / 10,
              version: config.version
            };
          }
          last = config?.state ?? 'unreachable';
        } finally {
          probe.close();
        }
      } else last = 'unreachable';
      const retry = new Promise<boolean>((resolve) => {
        poll = setTimeout(() => resolve(true), pollMs);
      });
      if (!(await Promise.race([retry, deadline.promise]))) throw timedOut(last);
    }
    /* eslint-enable no-await-in-loop */
  } finally {
    cancel();
    clearTimeout(poll);
  }
}

export async function restart(deps: ConnectionEnv, flags: RestartFlags) {
  const timeout = flags.timeout ?? parseDuration('--timeout', defaultTimeout);
  const active = await resolveActiveContext(deps, 'write');
  const result = await restartAndWait(deps, active, timeout);
  return { restarted: true, ...result };
}
