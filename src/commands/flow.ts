import type { Command } from '@commander-js/extra-typings';
import { type HactlContext, printJson } from '../cli/context.ts';
import { page, workflow } from '../cli/page.ts';
import { UsageError } from '../core/errors.ts';
import { parseRef } from '../ha/flow.ts';
import { readFileInput } from '../local/input.ts';
import { abortFlow, availableFlows, resumeFlow, startFlow } from '../operations/flow.ts';

const effects = `Requires HA configuration permissions (normally admin). No --dry-run. Starting can immediately create an entry. Inspecting a step can advance it. Submitting options may reload an integration. Never retry blindly: a lost response can mean success and repeating a start can duplicate entries.`;
const results = `JSON: a pending form (fields) or menu (menuOptions) includes id, domain, type and step. Keep the id (config:<flow_id> or options:<flow_id>) in the same HA context. References expire and cannot generally be listed. A created or updated result includes configEntry. Completion is not runtime health: check hactl get integration <entry-id>.

A step can wait for approval on the device, such as a pairing prompt. hactl waits up to 2 minutes for each step. Keep it running: disconnecting cancels the step and can leave a new entry in setup_error.`;
const limits = `Use trusted integrations only. Sensitivity metadata can be incomplete. Never supply credentials. Text defaults and suggestions are withheld. Sensitive fields, unsupported selectors, progress and external authorization stop the interaction. Cancel a pending step with hactl flow abort <ref>.`;
const submission = `Send one JSON or YAML mapping, not a patch. Use next_step_id for one menu choice. For forms, include all editable values you want to retain: omitted settings may clear or reset. A default applies on omission; suggested is a proposed value, not automatically submitted. Only submit visible editable fields.`;
const example = `Complete form example (use the fields HA returns):
  name: High temperature
  entity_id: sensor.temperature
  upper: 30
  hysteresis: 1

For config_invalid correct the input using the field errors and reference on stderr. On not_found inspect installed entries before restarting a flow.`;

export function addFlowCommand(parent: Command, ctx: HactlContext) {
  const flow = parent
    .command('flow')
    .summary('Follow stateful configuration forms and menus')
    .configureHelp(
      page({
        notice: effects,
        examples: [
          'hactl flow available',
          'hactl flow start threshold',
          'hactl flow submit config:example --file form.yaml'
        ],
        details: [results, submission, example, limits].join('\n\n')
      })
    );
  flow
    .command('available')
    .helpGroup(workflow.explore)
    .summary('List HA-advertised handlers without starting a flow')
    .configureHelp(
      page({
        examples: ['hactl flow available'],
        details: `Read only. JSON array by domain, with name and type (helper or integration) when known. HA advertises handlers including custom integrations, not guaranteed compatibility: dependencies may be missing or later steps unsupported. Options depend on the installed entry; check supportsOptions with hactl get integration <entry-id>.`
      })
    )
    .action(async () => {
      printJson(ctx, await availableFlows(ctx));
    });
  flow
    .command('start')
    .summary('Start creating a configuration entry')
    .argument('<domain>')
    .configureHelp(
      page({
        notice: effects,
        examples: ['hactl flow start threshold'],
        details: `Choose a domain from hactl flow available.\n\n${results}\n\n${limits}`
      })
    )
    .action(async (domain) => {
      printJson(ctx, await startFlow(ctx, 'config', domain));
    });
  flow
    .command('options')
    .summary('Start editing an existing entry in place')
    .argument('<entry-id>')
    .configureHelp(
      page({
        notice: effects,
        examples: ['hactl flow options 01JGFNKZ2GMEHB2BFZ2FAEXAMP'],
        details: `Use the native entry ID from hactl get integration, not a helper ID. Requires supportsOptions; otherwise conflict.\n\n${results}\n\n${submission}\n\n${limits}`
      })
    )
    .action(async (id) => {
      printJson(ctx, await startFlow(ctx, 'options', id));
    });
  flow
    .command('show')
    .summary('Ask HA for the current step')
    .argument('<ref>')
    .configureHelp(
      page({
        notice: effects,
        examples: ['hactl flow show config:example'],
        details: `HA runs the step again and may clear validation errors.\n\n${results}\n\n${limits}`
      })
    )
    .action(async (id) => {
      printJson(ctx, await resumeFlow(ctx, parseRef(id)));
    });
  flow
    .command('submit')
    .summary('Submit one form or menu selection')
    .argument('<ref>')
    .requiredOption('--file <path|->', 'YAML or JSON mapping; - reads stdin')
    .configureHelp(
      page({
        notice: effects,
        examples: [
          'hactl flow submit config:example --file form.yaml',
          'hactl flow submit options:example --file -'
        ],
        details: [submission, example, results, limits].join('\n\n')
      })
    )
    .action(async (id, { file }) => {
      const ref = parseRef(id);
      const input = await readFileInput(ctx, file).catch(() => {
        throw new UsageError(
          'Expected --file with one readable JSON-compatible YAML or JSON mapping'
        );
      });
      printJson(ctx, await resumeFlow(ctx, ref, input));
    });
  flow
    .command('abort')
    .summary('Cancel a pending interaction')
    .argument('<ref>')
    .configureHelp(
      page({
        examples: ['hactl flow abort options:example'],
        details: `Use the config:<flow_id> or options:<flow_id> reference in the original HA context. Cancels without fetching the step. Does not undo completed changes. JSON: id and type "aborted". Expired references fail not_found.`
      })
    )
    .action(async (id) => {
      printJson(ctx, await abortFlow(ctx, id));
    });
}
