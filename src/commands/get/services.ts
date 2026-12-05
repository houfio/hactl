import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { HaCommandError, NotFoundError } from '../../errors.ts';
import { services, toServices, translations } from '../../resources.ts';
import type { Secret } from '../../secret.ts';
import type { HaSession } from '../../ws.ts';
import {
  applyLimit,
  checkListFlags,
  filterFlag,
  idParameter,
  listFlags,
  parseResult,
  pick,
  printItems,
  withHa,
  type ListFlags
} from './read.ts';

const command = 'get_services';

const translationCommand = 'frontend/get_translations';

/** Empty when HA runs without the frontend. */
export async function serviceTexts(
  session: HaSession,
  token: Secret
): Promise<Record<string, string>> {
  try {
    const result = await session.send(translationCommand, { language: 'en', category: 'services' });
    return parseResult(translations, result, translationCommand, token).resources;
  } catch (error) {
    if (error instanceof HaCommandError) {
      return {};
    }
    throw error;
  }
}

interface ServiceFlags extends ListFlags {
  readonly domain?: string;
}

export const servicesCommand = buildCommand<ServiceFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List services, or show one with its fields',
    fullDescription: `List services, or show one with its fields

The id is <domain>.<service>, as \`hactl call\` and \`hactl query\` take it. A list has "id"
plus "name" and "description" when available. hactl requests English translations for
missing names and descriptions. Use --domain to list services in a domain.

An id adds:
  "target"    true when the service takes --entity, --area or --device
  "response"  when it returns data: required (use \`hactl query\`) or optional
              (\`hactl call --response\`)
  "fields"    the keys --data takes: "id", "name", "description", "required", "example"
              and "selector" (the type and limits of the value)

--limit caps the sorted list; --count prints {"count": n} for all matches. Neither can be
used with an id, and they cannot be combined.

Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.

  hactl get services --domain light
  hactl get services light.turn_on`
  },
  parameters: {
    flags: {
      domain: filterFlag('Only services in this domain, e.g. light', 'domain'),
      ...listFlags
    },
    positional: { kind: 'tuple', parameters: [idParameter('Service id, e.g. light.turn_on')] }
  },
  async func(flags, id) {
    checkListFlags(flags, id);
    const {
      value: [result, texts],
      token
    } = await withHa(this, async (session, activeToken) =>
      Promise.all([session.send(command), serviceTexts(session, activeToken)])
    );
    const all = toServices(parseResult(services, result, command, token), texts);
    if (id !== undefined && all.some((service) => service.id.startsWith(`${id}.`))) {
      throw new NotFoundError(
        `service "${id}" does not exist`,
        `"${id}" is a domain: use \`--domain ${id}\`.`
      );
    }
    const found = all.filter(
      (service) => flags.domain === undefined || service.id.startsWith(`${flags.domain}.`)
    );
    if (flags.count === true) {
      printJson(this, { count: found.length });
      return;
    }
    printItems(
      this,
      applyLimit(found, flags.limit),
      id,
      'service',
      (service) => pick(service, ['id', 'name', 'description']),
      token
    );
  }
});
