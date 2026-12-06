import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { repairIssues, toRepairs } from '../../resources.ts';
import {
  checkListFlags,
  filterFlag,
  idParameter,
  type ListFlags,
  listFlags,
  parseResult,
  printItems,
  readHa
} from './read.ts';

interface RepairFlags extends ListFlags {
  readonly domain?: string;
  readonly severity?: 'warning' | 'error' | 'critical';
}

export const repairsCommand = buildCommand<RepairFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List Repairs issues, or show one',
    fullDescription: `List Repairs issues, or show one

Prints a JSON array of Repairs issues, including ignored ones, sorted by "id", or []
if none match. With an ID (<domain>/<issue_id>), prints one object with the same fields.
Fields: "id", "domain", "issueId", "severity", "isFixable",
"ignored", "created", "translationKey", "translationPlaceholders" (absent fields omitted).

--domain and --severity can be combined. An ID not found after filtering fails with
not_found. --limit caps the sorted list; --count prints {"count": n} for all matches.
Neither can be used with an ID, and they cannot be combined.

Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.

Replace mqtt/broker_deprecated with an issue ID from your instance.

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
    positional: { kind: 'tuple', parameters: [idParameter('Issue ID in <domain>/<issue_id> form')] }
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
    printItems(this, issues, id, 'repairs issue', (issue) => issue, token, flags);
  }
});
