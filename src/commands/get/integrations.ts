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
    brief: 'List integrations and their health, or show one config entry',
    fullDescription: `List integrations and their health, or show one config entry

Lists Home Assistant config entries: one integration can have several entries.
Fields: "id", "domain", "title", "state", "reason" (why setup failed or is retried),
"disabled". An id adds "source", "supportsUnload" and "supportsReconfigure".
Filters combine. An unknown id is not_found.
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
