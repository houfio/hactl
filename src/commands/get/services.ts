import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { services, toServices } from '../../resources.ts';
import { filterFlag, idParameter, parseResult, pick, printItems, readHa } from './read.ts';

const command = 'get_services';

interface ServiceFlags {
  readonly domain?: string;
}

export const servicesCommand = buildCommand<ServiceFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List services, or show one with its fields',
    fullDescription: `List services, or show one with its fields

The id is <domain>.<service>, as \`hactl call\` takes it. A list has "id", "name" and
"description"; Home Assistant gives no name or description for many services.

An id adds:
  "target"    true when the service takes --entity, --area or --device
  "response"  optional or required, when it returns data (see \`hactl call --response\`)
  "fields"    the keys --data takes: "id", "name", "description", "required", "example"
              and "selector" (the type and limits of the value)

  hactl get services --domain light
  hactl get services light.turn_on`
  },
  parameters: {
    flags: { domain: filterFlag('Only services in this domain, e.g. light', 'domain') },
    positional: { kind: 'tuple', parameters: [idParameter('Service id, e.g. light.turn_on')] }
  },
  async func(flags, id) {
    const [result] = await readHa(this, [command]);
    const found = toServices(parseResult(services, result, command)).filter(
      (service) => flags.domain === undefined || service.id.startsWith(`${flags.domain}.`)
    );
    printItems(this, found, id, 'service', (service) =>
      pick(service, ['id', 'name', 'description'])
    );
  }
});
