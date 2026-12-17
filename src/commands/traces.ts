import type { Command } from '@commander-js/extra-typings';
import { printJson, type HactlContext } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { readTraces } from '../operations/traces.ts';

export function addTracesCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('traces')
    .summary('Read automation and script runs')
    .configureHelp(
      page({
        notice: `Use the entity ID, not the editor config ID. Requires an admin token. Stored variables can contain credentials.`,
        examples: [
          `hactl traces automation.evening`,
          `hactl traces automation.evening last --summary`,
          `hactl traces --event-context 01JGFNKZ2GMEHB2BFZ2FAEXAMPLE`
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

--summary applies only to a single run. It keeps run metadata and ordered steps
with type, path, time and recorded trigger platform, entity, from/to, condition
actual/operator/expected, selected branch, service, child and errors where known.
Outcomes: passed, failed, skipped (explicit only), error or unknown. Repeated
steps remain separate. An action attempt does not prove its effect. limitations
identifies steps_unavailable or unknown_result. No live-state reconstruction,
variable dumps, raw results or service data. Error markers preserve locations
without free-form messages. Omit --summary to read potentially sensitive details.

--event-context <id> takes a Home Assistant event context ID (printed as "context"
here and accepted by \`hactl logbook --event-context\`) and prints the run that
produced it, if a trace is still stored. Cannot combine with <id> or <run>.
This is an event context, not a hactl profile. Look for recorded effects with
\`hactl logbook --event-context <id> --since yesterday\` using the run's context.

Home Assistant keeps limited recent runs (stored_traces, 5 by default for
automations). Older runs are gone. An automation or script without an \`id\`
has no registry entry and no traces, failing not_found. An entity in another
domain is a usage_error. An unknown entity, run or context is not_found.

Access denied: ha_error. No answer within 10 seconds: timeout.`
      })
    )
    .argument('[id]', 'An automation.* or script.* entity ID')
    .argument('[run]', 'A run ID from the listing, or last')
    .option('--summary', 'Show recorded decisions and action attempts for a single run')
    .option('--event-context <id>', 'Print the run for this Home Assistant event context ID')
    .action(async (id, run, flags) => {
      printJson(ctx, await readTraces(ctx, flags, id, run));
    });
}
