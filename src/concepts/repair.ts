import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../cli/context.ts';
import {
  checkListFlags,
  filterFlag,
  idParameter,
  type ListFlags,
  listFlags,
  printItems
} from '../cli/list.ts';
import { byId, compact } from '../cli/util.ts';
import { withHa } from '../ha/http.ts';
import type { repairIssues } from '../ha/schemas.ts';
import type { Concept } from './index.ts';

export interface Repair {
  readonly id: string;
  readonly domain: string;
  readonly issueId: string;
  readonly severity?: string;
  readonly isFixable?: boolean;
  readonly ignored?: boolean;
  readonly created?: string;
  readonly translationKey?: string;
  readonly translationPlaceholders?: Readonly<Record<string, unknown>>;
}

export function toRepairs(file: typeof repairIssues.infer): Repair[] {
  return file.issues
    .map((issue) =>
      compact({
        id: `${issue.domain}/${issue.issue_id}`,
        domain: issue.domain,
        issueId: issue.issue_id,
        severity: issue.severity,
        isFixable: issue.is_fixable ?? undefined,
        ignored: issue.ignored,
        created: issue.created,
        translationKey: issue.translation_key ?? undefined,
        translationPlaceholders: issue.translation_placeholders ?? undefined
      })
    )
    .sort(byId);
}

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
    await withHa(this, async ({ read }) => {
      const issues = toRepairs(await read('repairIssues')).filter(
        (issue) =>
          (flags.domain === undefined || issue.domain === flags.domain) &&
          (flags.severity === undefined || issue.severity === flags.severity)
      );
      printItems(this, issues, id, 'repairs issue', (issue) => issue, flags);
    });
  }
});

export const repair: Concept = {
  name: 'repair',
  plural: 'repairs',
  get: repairsCommand
};
