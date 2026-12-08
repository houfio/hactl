import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../active.ts';
import { printJson, type HactlContext } from '../context.ts';
import { NotFoundError, UsageError } from '../errors.ts';
import { withHa } from '../ha.ts';
import { redactData } from '../redact.ts';
import {
  buildServiceData,
  callForResponse,
  checkTargets,
  explain,
  inOrder,
  responseSupport,
  serviceFlags,
  serviceParameter,
  type ServiceFlags,
  type ServiceId
} from './service.ts';

export const queryCommand = buildCommand<ServiceFlags, [ServiceId], HactlContext>({
  docs: {
    brief: 'Run a response-required service and print its data',
    fullDescription: `Run a response-required service and print its data

Calls a service ID (<domain>.<service>) and prints its response data as JSON. Only services Home Assistant says require a response run,
such as forecasts, calendar events, to-do items and statistics.
\`hactl get services <id>\` shows "response": "required" for these.
An unknown service fails not_found. A service whose response is optional or
unsupported fails usage_error. Use \`hactl call\` for those. Nothing is called in
either case. Treat a query as read-only only if you trust the integration's
claim about the service.

--entity, --area, --device, --floor and --label replace the same key in --data. A target naming nothing fails not_found before calling.
IDs inside --data pass through unchecked. A sole --entity all sends the special
all selector as a string (not every service accepts it).

If Home Assistant does not answer within 10 seconds, the command fails with
timeout and the service may still finish.

The response can hold private data. Recognizable secrets print as REDACTED.
Others may not.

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
    const data = buildServiceData(flags);
    const id = `${service.domain}.${service.service}`;
    await withHa(
      this,
      async ({ session, token, read }) => {
        try {
          await inOrder([
            responseSupport(read, service).then((support) => {
              if (support === undefined) {
                throw new NotFoundError(`service "${id}" does not exist`);
              }
              if (support !== 'required') {
                throw new UsageError(
                  `"${id}" is not marked as requiring a response`,
                  `Run it with \`hactl call ${id}\`.`
                );
              }
            }),
            checkTargets(read, flags)
          ]);
          printJson(this, redactData(await callForResponse(session, service, data, token), token));
        } catch (error) {
          throw explain(service, error as Error);
        }
      },
      active
    );
  }
});
