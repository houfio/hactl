import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { withHa } from '../../ha.ts';
import { toRepairs } from '../../resources.ts';
import {
  checkListFlags,
  filterFlag,
  idParameter,
  type ListFlags,
  listFlags,
  printItems
} from './read.ts';

interface RepairFlags extends ListFlags {
  readonly domain?: string;
  readonly severity?: 'warning' | 'error' | 'critical';
}

export const repairsCommand = buildCommand<RepairFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List Repairs issues, or show one',
    fullDescription: `List Repairs issues, or show one

Prints a JSON array of Repairs issues, ignored ones included, sorted by "id", or []
if none match. With an ID (<domain>/<issue_id>), prints one object. Fields: "id",
"domain", "issueId", "severity", "isFixable", "ignored", "created", "translationKey"
and "translationPlaceholders". Absent fields are omitted.

--domain and --severity combine. An ID not found after filtering fails with
not_found. --limit caps the sorted list. --count prints {"count": n}. Neither works
with an ID, and they cannot be combined.

Recognizable secrets print as REDACTED. Others may not.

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
    await withHa(this, async ({ read, token }) => {
      const issues = toRepairs(await read('repairIssues')).filter(
        (issue) =>
          (flags.domain === undefined || issue.domain === flags.domain) &&
          (flags.severity === undefined || issue.severity === flags.severity)
      );
      printItems(this, issues, id, 'repairs issue', (issue) => issue, token, flags);
    });
  }
});
