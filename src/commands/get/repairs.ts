import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { repairIssues, toRepairs } from '../../resources.ts';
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

interface RepairFlags {
  readonly domain?: string;
  readonly severity?: 'warning' | 'error' | 'critical';
  readonly limit?: number;
  readonly count?: boolean;
}

export const repairsCommand = buildCommand<RepairFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List Repairs issues, or show one',
    fullDescription: `List Repairs issues, or show one

Prints a JSON array of Repairs issues, including ignored ones, sorted by "id".
With an id (<domain>/<issue_id>), prints one object with the same fields.
Fields: "id", "domain", "issueId", "severity", "isFixable",
"ignored", "created", "translationKey", "translationPlaceholders" (absent fields omitted).

--domain and --severity can be combined. An id not found after filtering fails with
not_found. --limit caps the sorted list; --count prints {"count": n} for all matches.
Neither can be used with an id, and they cannot be combined.

Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.

  hactl get repairs --severity critical
  hactl get repairs mqtt/broker_deprecated`
  },
  parameters: {
    flags: {
      domain: filterFlag('Only issues of this domain, e.g. mqtt', 'domain'),
      severity: {
        kind: 'enum',
        values: ['warning', 'error', 'critical'],
        optional: true,
        brief: 'Only issues of this severity'
      },
      ...listFlags
    },
    positional: { kind: 'tuple', parameters: [idParameter('Issue id, <domain>/<issue_id>')] }
  },
  async func(flags, id) {
    checkListFlags(flags, id);
    const { value: results, token } = await readHa(this, ['repairs/list_issues']);
    const issues = toRepairs(
      parseResult(repairIssues, results[0], 'repairs/list_issues', token)
    ).filter(
      (issue) =>
        (flags.domain === undefined || issue.domain === flags.domain) &&
        (flags.severity === undefined || issue.severity === flags.severity)
    );
    if (flags.count === true) {
      printJson(this, { count: issues.length });
      return;
    }
    printItems(
      this,
      applyLimit(issues, flags.limit),
      id,
      'repairs issue',
      (issue) =>
        pick(issue, [
          'id',
          'domain',
          'issueId',
          'severity',
          'isFixable',
          'ignored',
          'created',
          'translationKey',
          'translationPlaceholders'
        ]),
      token
    );
  }
});
