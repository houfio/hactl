import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { withHa } from '../../ha.ts';
import { toIntegrations } from '../../resources.ts';
import {
  checkListFlags,
  filterFlag,
  idParameter,
  type ListFlags,
  listFlags,
  pick,
  printItems
} from './read.ts';

interface IntegrationFlags extends ListFlags {
  readonly domain?: string;
  readonly status?: string;
}

export const integrationsCommand = buildCommand<
  IntegrationFlags,
  [string | undefined],
  HactlContext
>({
  docs: {
    brief: 'List integration config entries and their states, or show one entry',
    fullDescription: `List integration config entries and their states, or show one entry

Prints a JSON array sorted by config entry ID. An integration can have multiple entries.
Fields: "id", "domain", "title", "state", "reason" and "disabled", when available.
With an entry ID, prints one object and adds "source", "supportsUnload" and
"supportsReconfigure". An ID not found after filtering fails with not_found.

--domain and --status match exact values and can be combined. No matches give [] in
list mode. --limit caps the sorted list; --count prints {"count": n} for all matches.
Neither can be used with an ID, and they cannot be combined.

Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.

  hactl get integrations --status setup_error
  hactl get integrations --domain mqtt --count`
  },
  parameters: {
    flags: {
      domain: filterFlag('Only entries of this integration domain, e.g. mqtt', 'domain'),
      status: filterFlag('Only entries in this state, e.g. loaded, setup_error', 'state'),
      ...listFlags
    },
    positional: { kind: 'tuple', parameters: [idParameter('Config entry ID')] }
  },
  async func(flags, id) {
    checkListFlags(flags, id);
    await withHa(this, async ({ read, token }) => {
      const entries = toIntegrations(await read('configEntries')).filter(
        (entry) =>
          (flags.domain === undefined || entry.domain === flags.domain) &&
          (flags.status === undefined || entry.state === flags.status)
      );
      printItems(
        this,
        entries,
        id,
        'integration',
        (entry) => pick(entry, ['id', 'domain', 'title', 'state', 'reason', 'disabled']),
        token,
        flags
      );
    });
  }
});
