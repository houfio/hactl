import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { resolveActiveContext } from '../local/active.ts';
import { coreLog, sourceLog, type LogFlags } from '../operations/logs.ts';

function parseLines(input: string): number {
  const lines = Number(input);
  if (!/^\d+$/.test(input) || !Number.isSafeInteger(lines) || lines < 1) {
    throw new UsageError('--lines must be a whole number, 1 or more');
  }
  return lines;
}

export const logsCommand = buildCommand<LogFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'Print or follow Home Assistant logs',
    fullDescription: page({
      notice: `Requires an admin token. Supervisor and app logs require Supervisor. --follow streams until Ctrl+C or a closed pipe.`,
      examples: [
        `hactl logs --lines 20`,
        `hactl logs --integration zha --follow`,
        `hactl logs supervisor`
      ],
      details: `Sources:
  (none)      the Core log, on every install type
  supervisor  the Supervisor's log
  <source>    the slug of an app (add-on), e.g. core_mosquitto
An unknown app fails not_found.

Output is plain text, oldest line first, without color codes. A record spanning
several lines counts as that many. Which levels are logged is up to Home
Assistant's logger settings.

Home Assistant offers the last 100 lines of the Core log, or up to 5000 with
--integration, going back only to its last start. A larger --lines prints what
there is. Other sources print 100 lines by default. --lines accepts a whole
number from 1 to 9007199254740991. Core must send its initial tail within 10
seconds of accepting the subscription, even if empty, or the command fails
ha_error. Supervisor and app sources have a 10-second header deadline and no
body deadline.

--follow keeps printing new lines and normally never ends. Ctrl+C exits
successfully, as does a closed output pipe. A lost connection, such as Home
Assistant restarting, fails unreachable after the printed lines. It does not
reconnect.

--integration limits the Core log to one integration and its libraries. It
cannot combine with a source. An unknown integration is not_found. Free text can
hold secrets, so review output before sharing it.`
    })
  },
  parameters: {
    flags: {
      lines: {
        kind: 'parsed',
        parse: parseLines,
        optional: true,
        brief: 'Print at most this many existing lines',
        placeholder: 'lines'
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
        {
          brief: 'Log source: supervisor or an app slug',
          placeholder: 'source',
          parse: String,
          optional: true
        }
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
    const env = {
      ...this,
      emit: (lines: readonly string[]) => {
        if (lines.length) this.process.stdout.write(`${lines.join('\n')}\n`);
      }
    };
    try {
      await (source === undefined
        ? coreLog(env, active, flags, closed)
        : sourceLog(env, active, source, flags, closed));
    } finally {
      stopListening?.();
    }
  }
});
