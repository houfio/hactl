import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../active.ts';
import { printJson, type HactlContext } from '../context.ts';
import { NotFoundError, UsageError } from '../errors.ts';
import { redactData } from '../redact.ts';
import { openHa } from '../ws.ts';
import {
  buildServiceData,
  callForResponse,
  checkTargets,
  explain,
  inOrder,
  readOnce,
  responseSupport,
  serviceFlags,
  serviceParameter,
  type ServiceFlags,
  type ServiceId
} from './service.ts';

export const queryCommand = buildCommand<ServiceFlags, [ServiceId], HactlContext>({
  docs: {
    brief: 'Run a service that only returns data, and print it',
    fullDescription: `Run a service that only returns data, and print it

Calls <domain>.<service> on the active context and prints its response data as JSON. It only
runs services that Home Assistant says require a response, such as forecasts, calendar
events, to-do items and statistics: \`hactl get services <id>\` shows "response": "required".
Any other service is refused with usage_error and nothing is called: use \`hactl call\`, also
for scripts. query relies on the integration's own claim that such a service changes nothing.

Targets: --entity, --area, --device, --floor and --label are repeatable and replace the same
key in --data, which holds the service's other fields. A target flag naming something that
does not exist fails with not_found and nothing is called. Ids in --data are not checked.
\`hactl get services <id>\` lists the fields.

The response can hold private data. Credentials in it and in error messages are printed as
REDACTED; a secret without a recognizable name or shape cannot be caught.

After 10 seconds without an answer the command fails with timeout.

  hactl query weather.get_forecasts --entity weather.home --data '{"type": "daily"}'
  hactl query todo.get_items --entity todo.shopping
  hactl query calendar.get_events --entity calendar.home --data '{"duration": {"days": 7}}'`
  },
  parameters: {
    flags: serviceFlags,
    positional: { kind: 'tuple', parameters: [serviceParameter] }
  },
  async func(flags, service) {
    const active = await resolveActiveContext(this);
    const { token } = active;
    const data = buildServiceData(flags);
    const id = `${service.domain}.${service.service}`;
    const session = await openHa(this.connect, active);
    try {
      const read = readOnce(session);
      await inOrder([
        responseSupport(read, service, token).then((support) => {
          if (support === undefined) {
            throw new NotFoundError(`service "${id}" does not exist`);
          }
          if (support !== 'required') {
            throw new UsageError(
              `"${id}" can change the instance, so query does not run it`,
              `Run it with \`hactl call ${id}\`.`
            );
          }
        }),
        checkTargets(read, flags, token)
      ]);
      printJson(this, redactData(await callForResponse(session, service, data, token), token));
    } catch (error) {
      throw explain(service, error as Error);
    } finally {
      session.close();
    }
  }
});
