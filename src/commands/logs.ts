import { buildCommand } from '@stricli/core';
import { type } from 'arktype';
import { resolveActiveContext, type ActiveContext } from '../active.ts';
import { causeMessage } from '../cause.ts';
import type { HactlContext } from '../context.ts';
import { baseUrl } from '../contexts.ts';
import {
  AdminRequiredError,
  HaCommandError,
  HaError,
  NotFoundError,
  UnreachableError,
  UsageError
} from '../errors.ts';
import { getConfig } from '../ha.ts';
import { createLineRedactor, redactText } from '../redact.ts';
import type { Secret } from '../secret.ts';
import type { HttpResponse } from '../stream.ts';
import { openHa, type HaSession } from '../ws.ts';
import { parseResult } from './get/read.ts';

const sourceLines = 100;
const firstEventMs = 10_000;

const logRecords = type('string[]');
const apps = type({ addons: type({ slug: 'string' }).array() });

interface LogFlags {
  readonly lines?: number;
  readonly follow?: boolean;
  readonly integration?: string;
}

function parseLines(input: string): number {
  const lines = Number(input);
  if (!/^\d+$/.test(input) || !Number.isSafeInteger(lines) || lines < 1) {
    throw new UsageError('--lines must be a whole number, 1 or more');
  }
  return lines;
}

const adminNeeded = () =>
  new AdminRequiredError('Home Assistant refused the log: logs need the token of an admin user');

function print(context: HactlContext, lines: readonly string[]): void {
  if (lines.length > 0) {
    context.process.stdout.write(`${lines.join('\n')}\n`);
  }
}

export function subscribeCoreLog(
  session: HaSession,
  integration: string | undefined,
  token: Secret,
  listen: (lines: string[]) => void,
  onError: (error: Error) => void
): Promise<unknown> {
  return session.stream(
    'system_log/subscribe_raw',
    integration === undefined ? {} : { integration },
    (event) => {
      try {
        listen(parseResult(logRecords, event, 'system_log/subscribe_raw', token));
      } catch (error) {
        onError(error as Error);
      }
    }
  );
}

/** The redacted tail, filtered to `integration`; fails after `firstEventMs` without an event. */
export async function coreLogTail(
  session: HaSession,
  integration: string | undefined,
  token: Secret
): Promise<string[]> {
  const redact = createLineRedactor(token);
  const first = Promise.withResolvers<string[]>();
  void subscribeCoreLog(
    session,
    integration,
    token,
    (lines) => first.resolve(redact(lines)),
    first.reject
  ).then(undefined, first.reject);
  return await Promise.race([
    first.promise,
    session.wait(firstEventMs).then(() => {
      throw new HaError('system_log/subscribe_raw sent no log');
    })
  ]);
}

async function coreLog(
  context: HactlContext,
  active: ActiveContext,
  flags: LogFlags,
  closed: Promise<void>
): Promise<void> {
  const { token } = active;
  const connecting = openHa(context.connect, active);
  const session = await Promise.race([connecting, closed]);
  if (session === undefined) {
    void connecting.then(
      (connection) => connection.close(),
      () => undefined
    );
    return;
  }
  const redact = createLineRedactor(token);
  let first = true;
  let received: () => void = () => undefined;
  let failed: (error: Error) => void = () => undefined;
  const tail = new Promise<void>((resolve, reject) => {
    received = resolve;
    failed = reject;
  });
  // Only awaited once the subscription is accepted.
  tail.catch(() => undefined);
  const listen = (lines: string[]) => {
    const text = redact(lines);
    if (first) {
      first = false;
      print(context, flags.lines === undefined ? text : text.slice(-flags.lines));
      received();
    } else if (flags.follow === true) {
      print(context, text);
    }
  };
  try {
    const { integration } = flags;
    const subscribed = subscribeCoreLog(session, integration, token, listen, failed);
    await Promise.race([subscribed, closed]);
    const receivedTail = await Promise.race([
      closed,
      tail.then(() => true),
      session.wait(firstEventMs).then(() => {
        throw new HaError('system_log/subscribe_raw sent no log');
      })
    ]);
    if (receivedTail && flags.follow === true) {
      session.keepAlive();
      await Promise.race([closed, session.lost()]);
    }
  } catch (error) {
    throw explain(error, flags);
  } finally {
    session.close();
  }
}

function explain(error: unknown, { integration }: LogFlags): unknown {
  if (!(error instanceof HaCommandError)) {
    return error;
  }
  if (error.haCode === 'unauthorized') {
    return adminNeeded();
  }
  if (error.haCode === 'not_found' && integration !== undefined) {
    return new NotFoundError(`integration "${integration}" does not exist`);
  }
  return error;
}

async function checkApp(session: HaSession, slug: string, token: Secret): Promise<void> {
  const result = await session.send('supervisor/api', { endpoint: '/addons', method: 'get' });
  const { addons } = parseResult(apps, result, 'supervisor/api /addons', token);
  if (!addons.some((app) => app.slug === slug)) {
    throw new NotFoundError(`app "${slug}" is not installed`);
  }
}

async function openLog(
  context: HactlContext,
  active: ActiveContext,
  path: string
): Promise<HttpResponse> {
  const { context: target, token } = active;
  const url = `${baseUrl(target)}${path}`;
  let response: HttpResponse;
  try {
    response = await context.httpStream(url, { Authorization: `Bearer ${token.reveal()}` });
  } catch (error) {
    throw new UnreachableError(`cannot reach ${url}: ${redactText(causeMessage(error), token)}`);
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
  context: HactlContext,
  active: ActiveContext,
  source: string
): Promise<void> {
  const config = await getConfig(context.fetch, active);
  if (!config.components.includes('hassio')) {
    throw new HaError(`the log of "${source}" needs Supervisor, which this instance does not have`);
  }
}

async function checkAppOnSession(
  context: HactlContext,
  active: ActiveContext,
  source: string,
  flags: LogFlags
): Promise<void> {
  const { token } = active;
  const session = await openHa(context.connect, active);
  try {
    await checkApp(session, source, token);
  } catch (error) {
    throw explain(error, flags);
  } finally {
    session.close();
  }
}

async function sourceLog(
  context: HactlContext,
  active: ActiveContext,
  source: string,
  flags: LogFlags,
  closed: Promise<void>
): Promise<void> {
  const { context: target, token } = active;
  const follow = flags.follow === true;
  const wanted = flags.lines ?? sourceLines;
  const root = source === 'supervisor' ? 'supervisor' : `addons/${encodeURIComponent(source)}`;
  // Supervisor gives at least 2 lines.
  const path = `/api/hassio/${root}/logs${follow ? '/follow' : ''}?lines=${Math.max(wanted, 2)}`;
  const opening = openLog(context, active, path);
  const startup = Promise.allSettled([
    checkSupervisor(context, active, source),
    source === 'supervisor' ? Promise.resolve() : checkAppOnSession(context, active, source, flags),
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
  const redact = createLineRedactor(token);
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
    print(context, lines.slice(skip));
    skip = Math.max(0, skip - lines.length);
  };
  const lost = (reason: string) =>
    new UnreachableError(`lost the log from ${baseUrl(target)}: ${reason}`);
  try {
    for await (const chunk of response.body) {
      const lines = `${partial}${chunk}`.split('\n');
      partial = lines.pop() ?? '';
      if (lines.length > 0) {
        take(redact(lines));
      }
    }
    if (partial !== '') {
      take(redact([partial]));
    }
  } catch (error) {
    if (!stopped) {
      throw lost(redactText(causeMessage(error), token));
    }
  } finally {
    response.close();
  }
  if (!follow) {
    print(context, collected.slice(-wanted));
  } else if (!stopped) {
    throw lost('the stream ended');
  }
}

export const logsCommand = buildCommand<LogFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'Print or follow the log of Home Assistant, Supervisor or an app',
    fullDescription: `Print or follow the log of Home Assistant, Supervisor or an app

Sources:
  (none)      the Core log, on every install type
  supervisor  the Supervisor's log
  <app slug>  that app's (add-on's) log, e.g. core_mosquitto
supervisor and apps need an instance with Supervisor. An app that is not installed is not_found.
Every source needs the token of an admin user. SSH is not used.

Output is plain text, not JSON, oldest line first, without color codes. A record spanning
several lines counts as that many. Which levels are logged is up to Home Assistant's logger
settings.

Existing lines: Home Assistant offers the last 100 lines of the Core log, or up to 5000 with
--integration, going back only to its last start; a larger --lines prints what there is.
Other sources print 100 lines unless --lines says otherwise.
--lines accepts only digits, up to 9007199254740991. Core must send its initial tail
within 10 seconds of accepting the subscription, even if the tail is empty.
Supervisor and app sources have a 10-second header deadline, but no body deadline.

--follow keeps printing new lines and normally never ends by itself. Press Ctrl+C to exit
successfully; a write to a closed output pipe also stops the command. If the connection is lost,
such as when Home Assistant restarts, it fails with unreachable after the lines already
printed. It does not reconnect.

--integration limits the Core log to one integration and the libraries it uses. It cannot
be combined with a source. An unknown integration is not_found.

Credentials are printed as REDACTED. Redaction cannot catch every secret in free text: one
without a recognizable name or shape is printed.

  hactl logs --lines 20
  hactl logs --integration zha --follow
  hactl logs supervisor`
  },
  parameters: {
    flags: {
      lines: {
        kind: 'parsed',
        parse: parseLines,
        optional: true,
        brief: 'Print at most this many existing lines',
        placeholder: 'n'
      },
      follow: {
        kind: 'boolean',
        optional: true,
        brief: 'Keep printing new lines until interrupted'
      },
      integration: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Only this integration (Core log only)',
        placeholder: 'domain'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [
        { brief: 'supervisor or an app slug', placeholder: 'source', parse: String, optional: true }
      ]
    }
  },
  async func(flags, source) {
    if (source !== undefined && flags.integration !== undefined) {
      throw new UsageError('--integration only applies to the Core log, without a source');
    }
    const active = await resolveActiveContext(this);
    let stopListening: (() => void) | undefined;
    const closed =
      flags.follow === true
        ? Promise.race([
            this.stdoutClosed(),
            new Promise<void>((resolve) => (stopListening = this.onInterrupt(resolve)))
          ])
        : this.stdoutClosed();
    try {
      await (source === undefined
        ? coreLog(this, active, flags, closed)
        : sourceLog(this, active, source, flags, closed));
    } finally {
      stopListening?.();
    }
  }
});
