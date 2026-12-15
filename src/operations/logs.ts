import { stripVTControlCharacters } from 'node:util';
import { type } from 'arktype';
import { causeMessage } from '../core/errors.ts';
import {
  AdminRequiredError,
  HaCommandError,
  HaError,
  NotFoundError,
  UnreachableError
} from '../core/errors.ts';
import { getConfig } from '../ha/http.ts';
import { parseResult, withHa } from '../ha/http.ts';
import type { ConnectionEnv } from '../ha/http.ts';
import type { HttpResponse } from '../ha/stream.ts';
import type { HttpStream } from '../ha/stream.ts';
import { openHaUnlessClosed, type HaSession } from '../ha/websocket.ts';
import type { ActiveContext } from '../local/active.ts';
import { baseUrl } from '../local/contexts.ts';

const sourceLines = 100;
const firstEventMs = 10_000;

const logRecords = type('string[]');
const apps = type({ addons: type({ slug: 'string' }).array() });

export interface LogFlags {
  readonly lines?: number;
  readonly follow?: boolean;
  readonly integration?: string;
}

const adminNeeded = () =>
  new AdminRequiredError('Home Assistant refused access to the log: it needs an admin token');

type LogEnv = ConnectionEnv & {
  fetch: typeof fetch;
  httpStream: HttpStream;
  emit: (lines: readonly string[]) => void;
};
const logLines = (records: readonly string[]): string[] =>
  records.flatMap((record) =>
    stripVTControlCharacters(record)
      .replace(/\r?\n$/, '')
      .split(/\r?\n/)
  );

function subscribeCoreLog(
  session: HaSession,
  integration: string | undefined,
  listen: (lines: string[]) => void,
  onError: (error: Error) => void
): Promise<unknown> {
  return session.stream(
    'system_log/subscribe_raw',
    integration === undefined ? {} : { integration },
    (event) => {
      try {
        listen(logLines(parseResult(logRecords, event, 'system_log/subscribe_raw')));
      } catch (error) {
        onError(error as Error);
      }
    }
  );
}

export async function coreLog(
  context: LogEnv,
  active: ActiveContext,
  flags: LogFlags,
  closed: Promise<void>
): Promise<void> {
  const session = await openHaUnlessClosed(context.connect, active, closed);
  if (session === undefined) {
    return;
  }
  let first = true;
  const tail = Promise.withResolvers<void>();
  // Only awaited once the subscription is accepted.
  tail.promise.catch(() => undefined);
  const listen = (lines: string[]) => {
    if (first) {
      first = false;
      context.emit(flags.lines === undefined ? lines : lines.slice(-flags.lines));
      tail.resolve();
    } else if (flags.follow === true) {
      context.emit(lines);
    }
  };
  try {
    const { integration } = flags;
    const subscribed = subscribeCoreLog(session, integration, listen, tail.reject);
    await Promise.race([subscribed, closed]);
    const receivedTail = await Promise.race([
      closed,
      tail.promise.then(() => true),
      session.wait(firstEventMs).then(() => {
        throw new HaError('system_log/subscribe_raw sent no log');
      })
    ]);
    if (receivedTail && flags.follow === true) {
      session.keepAlive();
      await Promise.race([closed, session.lost()]);
    }
  } catch (error) {
    throw explain(error, flags.integration);
  } finally {
    session.close();
  }
}

function explain(error: unknown, integration: string | undefined): unknown {
  if (!(error instanceof HaCommandError)) {
    return error;
  }
  if (error.haCode === 'not_found' && integration !== undefined) {
    return new NotFoundError(`integration "${integration}" does not exist`);
  }
  return error;
}

async function checkApp(session: HaSession, slug: string): Promise<void> {
  const result = await session.send('supervisor/api', { endpoint: '/addons', method: 'get' });
  const { addons } = parseResult(apps, result, 'supervisor/api /addons');
  if (!addons.some((app) => app.slug === slug)) {
    throw new NotFoundError(`app "${slug}" is not installed`);
  }
}

async function openLog(
  context: LogEnv,
  active: ActiveContext,
  path: string
): Promise<HttpResponse> {
  const { context: target, token } = active;
  const url = `${baseUrl(target)}${path}`;
  let response: HttpResponse;
  try {
    response = await context.httpStream(url, { Authorization: `Bearer ${token.reveal()}` });
  } catch (error) {
    throw new UnreachableError(`cannot reach ${url}: ${causeMessage(error)}`);
  }
  const { status } = response;
  if (status >= 200 && status < 300) {
    return response;
  }
  response.close();
  // /api/config checks the token alongside, so a 401 here means it is not an admin's.
  if (status === 401) {
    throw adminNeeded();
  }
  if (status >= 300 && status < 400) {
    throw new UnreachableError(
      `cannot reach ${url}: it redirects`,
      `Set the final URL with \`hactl ctx set ${target.name} --url <url>\`.`
    );
  }
  throw new HaError(`GET ${path} returned HTTP ${status}`);
}

async function checkSupervisor(
  context: LogEnv,
  active: ActiveContext,
  source: string
): Promise<void> {
  const config = await getConfig(context.fetch, active);
  if (!config.components.includes('hassio')) {
    throw new HaError(`the log of "${source}" needs Supervisor, which this instance does not have`);
  }
}

export async function sourceLog(
  context: LogEnv,
  active: ActiveContext,
  source: string,
  flags: LogFlags,
  closed: Promise<void>
): Promise<void> {
  const { context: target } = active;
  const follow = flags.follow === true;
  const wanted = flags.lines ?? sourceLines;
  const root = source === 'supervisor' ? 'supervisor' : `addons/${encodeURIComponent(source)}`;
  // Supervisor gives at least 2 lines.
  const path = `/api/hassio/${root}/logs${follow ? '/follow' : ''}?lines=${Math.max(wanted, 2)}`;
  const opening = openLog(context, active, path);
  const startup = Promise.allSettled([
    checkSupervisor(context, active, source),
    source === 'supervisor'
      ? Promise.resolve()
      : withHa(
          context,
          ({ session }) =>
            checkApp(session, source).catch((error: unknown) => {
              throw explain(error, flags.integration);
            }),
          active
        ),
    opening
  ]);
  const settled = await Promise.race([startup, closed]);
  if (settled === undefined) {
    void opening.then(
      (response) => response.close(),
      () => undefined
    );
    return;
  }
  const [config, app, opened] = settled;
  for (const check of [config, app]) {
    if (check.status === 'rejected') {
      if (opened.status === 'fulfilled') {
        opened.value.close();
      }
      throw check.reason;
    }
  }
  if (opened.status === 'rejected') {
    throw opened.reason;
  }
  const response = opened.value;
  let stopped = false;
  void closed.then(() => {
    stopped = true;
    response.close();
  });
  let partial = '';
  let skip = follow && wanted === 1 ? 1 : 0;
  const collected: string[] = [];
  const take = (lines: readonly string[]) => {
    if (!follow) {
      collected.push(...lines);
      return;
    }
    context.emit(lines.slice(skip));
    skip = Math.max(0, skip - lines.length);
  };
  const lost = (reason: string) =>
    new UnreachableError(`lost the log from ${baseUrl(target)}: ${reason}`);
  try {
    for await (const chunk of response.body) {
      const lines = `${partial}${chunk}`.split('\n');
      partial = lines.pop() ?? '';
      if (lines.length > 0) {
        take(logLines(lines));
      }
    }
    if (partial !== '') {
      take(logLines([partial]));
    }
  } catch (error) {
    if (!stopped) {
      throw lost(causeMessage(error));
    }
  } finally {
    response.close();
  }
  if (!follow) {
    context.emit(collected.slice(-wanted));
  } else if (!stopped) {
    throw lost('the stream ended');
  }
}
