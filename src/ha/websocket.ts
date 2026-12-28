import { type } from 'arktype';
import {
  AdminRequiredError,
  HaCommandError,
  HaError,
  TimeoutError,
  UnauthorizedError,
  UnreachableError
} from '../core/errors.ts';
import { adminHint, unauthorizedHint, type ActiveContext } from '../local/active.ts';
import { baseUrl, type ContextDefinition } from '../local/contexts.ts';
import type { Connect, Socket } from './socket.ts';

const message = type({ type: 'string' });

// Integrations can ask a recorder or cloud service before they answer these.
const slowCommands = new Set(['media_source/browse_media', 'media_source/resolve_media']);
const slowTimeoutMs = 60_000;

// A reply to one of these may legitimately take a while, so silence is a timeout, not a lost connection.
const timedCommands = new Set([
  ...slowCommands,
  'recorder/get_statistics_metadata',
  'recorder/statistics_during_period',
  'render_template',
  'trace/list',
  'trace/get',
  'trace/contexts',
  'logbook/get_events',
  'history/history_during_period'
]);
const eventMessage = type({ id: 'number', event: 'unknown' });
const replyMessage = type({ type: "'pong'", id: 'number' })
  .or({ type: "'result'", id: 'number', success: 'true', result: 'unknown' })
  .or({
    type: "'result'",
    id: 'number',
    success: 'false',
    error: { message: 'string', 'code?': 'string', 'translation_key?': 'string | null' }
  });

export interface HaSession {
  /** Sends one command and resolves with its `result`. */
  readonly send: (
    command: string,
    parameters?: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  /** Passes each event of `eventType` to `listener` until the session closes. */
  readonly subscribe: (eventType: string, listener: (event: unknown) => void) => Promise<void>;
  /** Sends a command that answers with events, each passed to `listener` until the session closes. */
  readonly stream: (
    command: string,
    parameters: Readonly<Record<string, unknown>>,
    listener: (event: unknown) => void
  ) => Promise<void>;
  /** Rejects when the connection is lost; never resolves. */
  readonly lost: () => Promise<never>;
  /** Pings every `intervalMs`, so a connection that stops answering counts as lost. */
  readonly keepAlive: (intervalMs?: number) => void;
  /** Resolves after `ms`, or rejects as soon as the connection is lost. */
  readonly wait: (ms: number) => Promise<void>;
  readonly close: () => void;
}

function webSocketUrl(context: ContextDefinition): string {
  return `${baseUrl(context).replace(/^http/, 'ws')}/api/websocket`;
}

/** Opens a session unless `closed` wins the race; a session that arrives late is closed again. */
export async function openHaUnlessClosed(
  connect: Connect,
  active: ActiveContext,
  closed: Promise<void>
): Promise<HaSession | undefined> {
  const connecting = openHa(connect, active);
  const session = await Promise.race([connecting, closed.then(() => undefined)]);
  if (session === undefined) {
    void connecting.then(
      (c) => c.close(),
      () => undefined
    );
  }
  return session;
}

/** Opens an authenticated session with the context's HA WebSocket API. */
export async function openHa(
  connect: Connect,
  active: ActiveContext,
  timeoutMs = 10_000
): Promise<HaSession> {
  const { context } = active;
  const token = await active.bearer();
  const url = webSocketUrl(context);
  const pending = new Map<
    number,
    { command: string; resolve: (result: unknown) => void; reject: (error: Error) => void }
  >();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const listeners = new Map<number, { command: string; listener: (event: unknown) => void }>();
  const waiting = new Set<(error: Error) => void>();
  let lost: Error | undefined;
  let nextId = 1;
  let finished = false;
  let socket: Socket | undefined;

  return new Promise((resolveSession, rejectSession) => {
    const close = () => {
      finished = true;
      timers.forEach(clearTimeout);
      socket?.close();
    };
    const fail = (error: Error) => {
      if (finished) {
        return;
      }
      lost = error;
      close();
      rejectSession(error);
      waiting.forEach((reject) => reject(error));
      pending.forEach((request) => request.reject(error));
      pending.clear();
    };
    const timeout = (onTimeout: () => void, ms = timeoutMs) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        onTimeout();
      }, ms);
      timers.add(timer);
      return timer;
    };
    const unreachable = (reason: string) => new UnreachableError(`cannot reach ${url}: ${reason}`);
    const notHa = (value?: unknown) => {
      const id =
        typeof value === 'object' && value !== null && 'id' in value ? value.id : undefined;
      const command =
        typeof id === 'number' ? (pending.get(id) ?? listeners.get(id))?.command : undefined;
      return new HaError(
        `${url} did not answer like Home Assistant${command === undefined ? '' : ` for ${command}`}`
      );
    };

    const send = (
      command: string,
      parameters?: Readonly<Record<string, unknown>>,
      listener?: (event: unknown) => void
    ) =>
      new Promise<unknown>((resolve, reject) => {
        if (finished) {
          reject(lost ?? unreachable('the connection is closed'));
          return;
        }
        const id = nextId++;
        const limitMs = slowCommands.has(command) ? slowTimeoutMs : timeoutMs;
        const timer = timeout(() => {
          const reason = `no answer to ${command} within ${limitMs / 1000} seconds`;
          // HA answers a call only when the service is done, so silence is not a lost connection.
          if (command === 'call_service') {
            const restarting =
              parameters?.['domain'] === 'homeassistant' && parameters?.['service'] === 'restart';
            fail(
              new TimeoutError(
                `the call was sent, but there was ${reason}`,
                restarting
                  ? 'The restart may still succeed: `hactl restart` waits for Home Assistant to come back.'
                  : 'Use `hactl get entity` to check affected states. The service may still be running or have succeeded.'
              )
            );
          } else {
            fail(
              timedCommands.has(command)
                ? new TimeoutError(`there was ${reason}`)
                : unreachable(reason)
            );
          }
        }, limitMs);
        pending.set(id, {
          command,
          resolve: (result) => {
            clearTimeout(timer);
            timers.delete(timer);
            resolve(result);
          },
          reject: (error) => {
            clearTimeout(timer);
            timers.delete(timer);
            reject(error);
          }
        });
        if (listener !== undefined) {
          listeners.set(id, { command, listener });
        }
        socket?.send(JSON.stringify({ ...parameters, id, type: command }));
      });

    const session: HaSession = {
      send: (command, parameters) => send(command, parameters),
      subscribe: async (eventType, listener) => {
        await send('subscribe_events', { event_type: eventType }, listener);
      },
      stream: async (command, parameters, listener) => {
        await send(command, parameters, listener);
      },
      lost: () =>
        new Promise((_, reject) => {
          if (finished) {
            reject(lost ?? unreachable('the connection is closed'));
            return;
          }
          waiting.add(reject);
        }),
      keepAlive: (intervalMs = 30_000) => {
        const ping = () => {
          const timer = setTimeout(() => {
            timers.delete(timer);
            // A missing pong fails the session, which `lost` reports.
            send('ping').then(ping, () => undefined);
          }, intervalMs);
          timers.add(timer);
        };
        ping();
      },
      wait: (ms) =>
        new Promise((resolve, reject) => {
          if (finished) {
            reject(lost ?? unreachable('the connection is closed'));
            return;
          }
          waiting.add(reject);
          timers.add(
            setTimeout(() => {
              waiting.delete(reject);
              resolve();
            }, ms)
          );
        }),
      close
    };

    const authTimer = timeout(() =>
      fail(unreachable(`no answer within ${timeoutMs / 1000} seconds`))
    );
    socket = connect(url, {
      closed: (reason) => fail(unreachable(reason)),
      received: (data) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          fail(notHa());
          return;
        }
        const msg = message(parsed);
        if (msg instanceof type.errors) {
          fail(notHa(parsed));
          return;
        }
        switch (msg.type) {
          case 'auth_required':
            socket?.send(JSON.stringify({ type: 'auth', access_token: token.reveal() }));
            return;
          case 'auth_ok':
            clearTimeout(authTimer);
            timers.delete(authTimer);
            resolveSession(session);
            return;
          case 'auth_invalid':
            fail(
              new UnauthorizedError(
                `the token for context "${context.name}" was rejected`,
                unauthorizedHint(active)
              )
            );
            return;
          case 'pong':
          case 'result': {
            const reply = replyMessage(parsed);
            if (reply instanceof type.errors) {
              fail(notHa(parsed));
              return;
            }
            const request = pending.get(reply.id);
            if (request === undefined) {
              return;
            }
            pending.delete(reply.id);
            if (reply.type === 'pong') {
              request.resolve(undefined);
            } else if (reply.success) {
              request.resolve(reply.result);
            } else {
              request.reject(
                // A refusal to a token HA otherwise accepted means the token is not an admin's.
                reply.error.code === 'unauthorized'
                  ? new AdminRequiredError(
                      `Home Assistant refused ${request.command}: it needs an admin token`,
                      adminHint(active)
                    )
                  : new HaCommandError(
                      `${request.command} failed: ${reply.error.message}`,
                      reply.error.code,
                      reply.error.translation_key ?? undefined
                    )
              );
            }
            return;
          }
          case 'event': {
            const event = eventMessage(parsed);
            if (event instanceof type.errors) {
              fail(notHa(parsed));
              return;
            }
            listeners.get(event.id)?.listener(event.event);
            return;
          }
          default:
        }
      }
    });
  });
}
