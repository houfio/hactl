import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { AdminRequiredError, HaCommandError } from '../../errors.ts';
import { parseResult, withHa } from '../../ha.ts';
import { blueprints, toBlueprints, type Blueprint } from '../../resources.ts';
import { adminHint } from '../integration.ts';
import {
  checkListFlags,
  filterFlag,
  idParameter,
  listFlags,
  pick,
  printItems,
  type ListFlags
} from './read.ts';

interface BlueprintFlags extends ListFlags {
  readonly domain?: string;
}

const blueprintDomains = ['automation', 'script', 'template'] as const;

export const blueprintsCommand = buildCommand<BlueprintFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List blueprints, or show one',
    fullDescription: `List blueprints, or show one

Prints a JSON array sorted by "id" (<domain>/<path>): { "id", "name", "domain" } for
each blueprint of the automation, script and template domains, or [] if none are
installed. A blueprint Home Assistant cannot load prints { "id", "domain", "error" }
with its message instead. --domain limits the list to one domain.

With an ID like automation/homeassistant/motion_light.yaml, prints one object or
fails with not_found, adding "description", "inputs", "sourceUrl" and "author"
from the blueprint metadata when set. "inputs" maps each input's key to its
metadata — name, description, selector and default.

Listing blueprints needs an admin token. --limit caps the list. --count prints
{"count": n}. Neither works with an ID, and they cannot be combined.

Recognizable secrets print as REDACTED. Others may not.

  hactl get blueprints
  hactl get blueprints --domain automation
  hactl get blueprints automation/homeassistant/motion_light.yaml`
  },
  parameters: {
    flags: {
      domain: filterFlag('Only blueprints of this domain, e.g. automation', 'domain'),
      ...listFlags
    },
    positional: { kind: 'tuple', parameters: [idParameter('Blueprint ID (<domain>/<path>)')] }
  },
  async func(this: HactlContext, flags, id) {
    checkListFlags(flags, id);
    const domains: readonly string[] =
      flags.domain === undefined ? blueprintDomains : [flags.domain];
    await withHa(this, async ({ session, token, active }) => {
      const items = (
        await Promise.all(
          domains.map(async (domain): Promise<readonly Blueprint[]> => {
            let data: unknown;
            try {
              data = await session.send('blueprint/list', { domain });
            } catch (error) {
              if (error instanceof HaCommandError && error.haCode === 'unauthorized') {
                throw new AdminRequiredError(
                  'Home Assistant refused the blueprint list: it needs an admin token',
                  adminHint(active)
                );
              }
              throw error;
            }
            return toBlueprints(
              domain,
              parseResult(blueprints, data, `blueprint/list ${domain}`, token)
            );
          })
        )
      )
        .flat()
        .sort((a, b) => a.id.localeCompare(b.id));
      printItems(
        this,
        items,
        id,
        'blueprint',
        (item) => pick(item, ['id', 'name', 'domain', 'error']),
        token,
        flags
      );
    });
  }
});
