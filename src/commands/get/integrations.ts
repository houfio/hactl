import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { configEntries, toIntegrations } from '../../resources.ts';
import {
  applyLimit,
  checkListFlags,
  filterFlag,
  idParameter,
  listFlags,
  parseResult,
  pick,
  printItems,
  readHa
} from './read.ts';

interface IntegrationFlags {
  readonly domain?: string;
  readonly status?: string;
  readonly limit?: number;
  readonly count?: boolean;
}

export const integrationsCommand = buildCommand<
  IntegrationFlags,
  [string | undefined],
  HactlContext
>({
  docs: {
    brief: 'List integration config entries and their states, or show one entry',
    fullDescription: `List integration config entries and their states, or show one entry

Prints a JSON array sorted by config entry id. An integration can have multiple entries.
Fields: "id", "domain", "title", "state", "reason" and "disabled", when available.
With an entry id, prints one object and adds "source", "supportsUnload" and
"supportsReconfigure". An id not found after filtering fails with not_found.

--domain and --status match exact values and can be combined. No matches give [] in
list mode. --limit caps the sorted list; --count prints {"count": n} for all matches.
Neither can be used with an id, and they cannot be combined.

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
    positional: { kind: 'tuple', parameters: [idParameter('Config entry id')] }
  },
  async func(flags, id) {
    checkListFlags(flags, id);
    const { value: results, token } = await readHa(this, ['config_entries/get']);
    const entries = toIntegrations(
      parseResult(configEntries, results[0], 'config_entries/get', token)
    ).filter(
      (entry) =>
        (flags.domain === undefined || entry.domain === flags.domain) &&
        (flags.status === undefined || entry.state === flags.status)
    );
    if (flags.count === true) {
      printJson(this, { count: entries.length });
      return;
    }
    printItems(
      this,
      applyLimit(entries, flags.limit),
      id,
      'integration',
      (entry) => pick(entry, ['id', 'domain', 'title', 'state', 'reason', 'disabled']),
      token
    );
  }
});
