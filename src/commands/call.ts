import { buildCommand } from '@stricli/core';
import { printJson, type HactlContext } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { parseData, parseServiceId, type ServiceId } from '../kinds/service.ts';
import { runCall, type CallFlags } from '../operations/call.ts';

const targetFlag = (kind: string) =>
  ({
    kind: 'parsed',
    parse: String,
    variadic: true,
    optional: true,
    brief: `Target ${kind} ID (repeatable)`,
    placeholder: 'id'
  }) as const;

const serviceFlags = {
  entity: targetFlag('entity'),
  area: targetFlag('area'),
  device: targetFlag('device'),
  floor: targetFlag('floor'),
  label: targetFlag('label'),
  data: {
    kind: 'parsed',
    parse: parseData,
    optional: true,
    brief: 'Service fields as a JSON object',
    placeholder: 'json'
  }
} as const;

const serviceParameter = {
  brief: 'Service ID in <domain>.<service> form',
  placeholder: 'service',
  parse: parseServiceId
} as const;

export const callCommand = buildCommand<CallFlags, [ServiceId], HactlContext>({
  docs: {
    brief: 'Call a service and print the reported state changes',
    fullDescription: page({
      notice: `Runs without confirmation and can change Home Assistant. Preview the targets first.`,
      examples: [
        `hactl call light.turn_on --area kitchen --dry-run`,
        `hactl call light.turn_on --area kitchen --data '{"brightness_pct": 50}'`,
        `hactl call script.report --response`
      ],
      details: `Find service IDs and accepted --data fields with
\`hactl get services\`. A service Home Assistant marks as requiring a response,
such as weather.get_forecasts or calendar.get_events, is called and its
response data printed, as with --response. Reloading an integration is a
service call too: \`hactl call homeassistant.reload_config_entry\`.

--entity, --area, --device, --floor and --label replace the same key in --data.
A target naming nothing fails not_found before calling. IDs inside --data pass
through unchecked. A sole --entity all sends the special all selector as a
string (not every service accepts it).

Prints a JSON array of the states Home Assistant reports as changed while it
handled the call: "id", "state" and "attributes" exactly as Home Assistant
returns them, sorted by id. [] means nothing changed in that time. Changes a
device reports after Home Assistant answered are not included — wait for one
with \`hactl watch --entity <id> --until <state> --timeout <duration>\`.

--response prints the service's response JSON instead of changed states, for a
service whose "response" is "optional"; on a service that returns none it fails
ha_error with Home Assistant's message.

--dry-run does not invoke the service or validate its data. It checks targets, then prints {"service", "data",
"entities"}: the ID, the data that would be sent and the resolved entity IDs
sorted, group and scene members included. "data" is omitted when empty.
--dry-run cannot combine with --response.

Home Assistant answers when the service is done. After 10 seconds without an
answer the command fails with timeout and the call may still succeed, as with
homeassistant.restart or a long script. For a restart, \`hactl restart\` waits
until Home Assistant runs again.`
    })
  },
  parameters: {
    flags: {
      ...serviceFlags,
      dryRun: {
        kind: 'boolean',
        optional: true,
        brief: 'Print what the call would target without calling it'
      },
      response: {
        kind: 'boolean',
        optional: true,
        brief: "Print the service's response data instead of the changed states"
      }
    },
    positional: {
      kind: 'tuple',
      parameters: [serviceParameter]
    }
  },
  async func(flags, service) {
    printJson(this, await runCall(this, flags, service));
  }
});
