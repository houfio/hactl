import { buildCommand } from '@stricli/core';
import { printJson, type HactlContext } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { readTraces, type TraceFlags } from '../operations/traces.ts';

export const tracesCommand = buildCommand<
  TraceFlags,
  [string | undefined, string | undefined],
  HactlContext
>({
  docs: {
    brief: 'Read automation and script runs',
    fullDescription: page({
      notice: `Use the entity ID, not the editor config ID. Requires an admin token. Stored variables can contain credentials.`,
      examples: [
        `hactl traces automation.evening`,
        `hactl traces automation.evening last --summary`,
        `hactl traces --context 01JGFNKZ2GMEHB2BFZ2FAEXAMPLE`
      ],
      details: `With an entity ID, prints the runs Home Assistant stored for that automation or
script as a JSON array, oldest first, or []. Each run has "run", "start" and
"state", plus "finish", "execution", "trigger", "lastStep", "error" and
"notTriggered" when recorded. With <run> or last (the newest run), prints one
run: those fields, its "context" ID when recorded, and "steps" in the order
they happened. Each step has "path", "time" and, when present, "result",
"error", "templateErrors", changed "variables" (without "this") and "child".
A step's "child" names a script run it started as {"id", "run"}. Read it with
\`hactl traces <id> <run>\`. The run's configuration and blueprint inputs are
left out.

--summary applies only to a single run. It keeps the run's metadata plus the
final step and steps with errors, omitting "variables".

--context <id> takes a Home Assistant event context ID (printed as "context"
here and accepted by \`hactl logbook --context\`) and prints the run that
produced it, if a trace is still stored. Cannot combine with <id> or <run>.
This is an event context, not a hactl profile.

Home Assistant keeps limited recent runs (stored_traces, 5 by default for
automations). Older runs are gone. An automation or script without an \`id\`
has no registry entry and no traces, failing not_found. An entity in another
domain is a usage_error. An unknown entity, run or context is not_found.

Access denied: ha_error. No answer within 10 seconds: timeout.`
    })
  },
  parameters: {
    flags: {
      summary: {
        kind: 'boolean',
        optional: true,
        brief: 'Keep run metadata and only the final step and steps with errors'
      },
      context: {
        kind: 'parsed',
        parse: String,
        optional: true,
        brief: 'Print the run for this Home Assistant event context ID',
        placeholder: 'id'
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'An automation.* or script.* entity ID',
          placeholder: 'id',
          parse: String,
          optional: true
        },
        {
          brief: 'A run ID from the listing, or last',
          placeholder: 'run',
          parse: String,
          optional: true
        }
      ]
    }
  },
  async func(flags, id, run) {
    printJson(this, await readTraces(this, flags, id, run));
  }
});
