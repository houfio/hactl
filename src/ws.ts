import { type } from 'arktype';
import { baseUrl, type ContextDefinition } from './contexts.ts';
import {
  HaCommandError,
  HaError,
  TimeoutError,
  UnauthorizedError,
  UnreachableError
} from './errors.ts';
import type { Secret } from './secret.ts';
import type { Connect, Socket } from './socket.ts';

const message = type({
  type: 'string',
  'id?': 'number',
  'success?': 'boolean',
  'result?': 'unknown',
  'event?': 'unknown',
  'error?': { message: 'string', 'code?': 'string', 'translation_key?': 'string | null' }
});

export interface HaSession {
  /** Sends one command and resolves with its `result`. */
  readonly send: (
    command: string,
    parameters?: Readonly<Record<string, unknown>>
  ) => Promise<unknown>;
  /** Passes each event of `eventType` to `listener` until the session closes. */
  readonly subscribe: (eventType: string, listener: (event: unknown) => void) => Promise<void>;
  /** Resolves after `ms`, or rejects as soon as the connection is lost. */
  readonly wait: (ms: number) => Promise<void>;
  readonly close: () => void;
}

export function webSocketUrl(context: ContextDefinition): string {
  return `${baseUrl(context).replace(/^http/, 'ws')}/api/websocket`;
}

/** Opens an authenticated session with the context's HA WebSocket API. */
export function openHa(
  connect: Connect,
  context: ContextDefinition,
  token: Secret,
  timeoutMs = 10_000
): Promise<HaSession> {
  const url = webSocketUrl(context);
  const pending = new Map<
    number,
    { command: string; resolve: (result: unknown) => void; reject: (error: Error) => void }
  >();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const listeners = new Map<number, (event: unknown) => void>();
  const waiting = new Set<(error: Error) => void>();
  let lost: Error | undefined;
  let nextId = 1;
  let finished = false;
  let socket: Socket | undefined;

  return new Promise((resolveSession, rejectSession) => {
    const fail = (error: Error) => {
      if (finished) {
        return;
      }
      finished = true;
      lost = error;
      timers.forEach(clearTimeout);
      socket?.close();
      rejectSession(error);
      waiting.forEach((reject) => reject(error));
      pending.forEach((request) => request.reject(error));
      pending.clear();
    };
    const timeout = (onTimeout: () => void) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        onTimeout();
      }, timeoutMs);
      timers.add(timer);
      return timer;
    };
    const unreachable = (reason: string) => new UnreachableError(`cannot reach ${url}: ${reason}`);
    const notHa = () => new HaError(`${url} did not answer like Home Assistant`);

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
        const timer = timeout(() => {
          const reason = `no answer to ${command} within ${timeoutMs / 1000} seconds`;
          // HA answers a call only when the service is done, so silence is not a lost connection.
          fail(
            command === 'call_service'
              ? new TimeoutError(
                  `the call was sent, but there was ${reason}`,
                  'It may still be running or have succeeded. Check with `hactl get`.'
                )
              : unreachable(reason)
          );
        });
        pending.set(id, {
          command,
          resolve: (result) => {
            clearTimeout(timer);
            timers.delete(timer);
            resolve(result);
          },
          reject
        });
        if (listener !== undefined) {
          listeners.set(id, listener);
        }
        socket?.send(JSON.stringify({ ...parameters, id, type: command }));
      });

    const session: HaSession = {
      send: (command, parameters) => send(command, parameters),
      subscribe: async (eventType, listener) => {
        await send('subscribe_events', { event_type: eventType }, listener);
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
      close: () => {
        finished = true;
        timers.forEach(clearTimeout);
        socket?.close();
      }
    };

    const authTimer = timeout(() =>
      fail(unreachable(`no answer within ${timeoutMs / 1000} seconds`))
    );
    socket = connect(url, {
      opened: () => undefined,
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
          fail(notHa());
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
                `Store a new token with \`hactl ctx token-set ${context.name}\`.`
              )
            );
            return;
          case 'result': {
            const request = msg.id === undefined ? undefined : pending.get(msg.id);
            if (request === undefined || msg.id === undefined) {
              return;
            }
            pending.delete(msg.id);
            if (msg.success === true) {
              request.resolve(msg.result);
            } else {
              const error = new HaCommandError(
                `${request.command} failed: ${msg.error?.message ?? 'unknown error'}`,
                msg.error?.code,
                msg.error?.translation_key ?? undefined
              );
              request.reject(error);
              fail(error);
            }
            return;
          }
          case 'event':
            if (msg.id !== undefined) {
              listeners.get(msg.id)?.(msg.event);
            }
            return;
          default:
        }
      }
    });
  });
}
