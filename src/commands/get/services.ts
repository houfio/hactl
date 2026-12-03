import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { HaCommandError, NotFoundError } from '../../errors.ts';
import { services, toServices, translations } from '../../resources.ts';
import type { HaSession } from '../../ws.ts';
import { filterFlag, idParameter, parseResult, pick, printItems, withHa } from './read.ts';

const command = 'get_services';

const translationCommand = 'frontend/get_translations';

/** Empty when HA runs without the frontend. Send last: a failed command ends the session. */
async function serviceTexts(session: HaSession): Promise<Record<string, string>> {
  try {
    const result = await session.send(translationCommand, { language: 'en', category: 'services' });
    return parseResult(translations, result, translationCommand).resources;
  } catch (error) {
    if (error instanceof HaCommandError) {
      return {};
    }
    throw error;
  }
}

interface ServiceFlags {
  readonly domain?: string;
}

export const servicesCommand = buildCommand<ServiceFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List services, or show one with its fields',
    fullDescription: `List services, or show one with its fields

The id is <domain>.<service>, as \`hactl call\` takes it. A list has "id", "name" and
"description", in English; some services and fields have neither.

An id adds:
  "target"    true when the service takes --entity, --area or --device
  "response"  when it returns data: required (use \`hactl query\`) or optional
              (\`hactl call --response\`)
  "fields"    the keys --data takes: "id", "name", "description", "required", "example"
              and "selector" (the type and limits of the value)

Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.

  hactl get services --domain light
  hactl get services light.turn_on`
  },
  parameters: {
    flags: { domain: filterFlag('Only services in this domain, e.g. light', 'domain') },
    positional: { kind: 'tuple', parameters: [idParameter('Service id, e.g. light.turn_on')] }
  },
  async func(flags, id) {
    const {
      value: [result, texts],
      token
    } = await withHa(
      this,
      async (session) => [await session.send(command), await serviceTexts(session)] as const
    );
    const all = toServices(parseResult(services, result, command), texts);
    if (id !== undefined && all.some((service) => service.id.startsWith(`${id}.`))) {
      throw new NotFoundError(
        `service "${id}" does not exist`,
        `"${id}" is a domain: use \`--domain ${id}\`.`
      );
    }
    const found = all.filter(
      (service) => flags.domain === undefined || service.id.startsWith(`${flags.domain}.`)
    );
    printItems(
      this,
      found,
      id,
      'service',
      (service) => pick(service, ['id', 'name', 'description']),
      token
    );
  }
});
