import { filterFlag, type ListFlags } from '../core/list.ts';
import { byId, compact } from '../core/util.ts';
import type { repairIssues } from '../ha/schemas.ts';
import { type KindDefinition, defineKind } from './kind.ts';

interface Repair {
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

function toRepairs(file: typeof repairIssues.infer): Repair[] {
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

export const repair = defineKind({
  name: 'repair' as const,
  plural: 'repairs',
  get: {
    brief: 'List Repairs issues, or show one',
    help: `Prints a JSON array of Repairs issues, ignored ones included, sorted by "id", or []
if none match. With an ID (<domain>/<issue_id>), prints one object. Fields: "id",
"domain", "issueId", "severity", "isFixable", "ignored", "created", "translationKey"
and "translationPlaceholders". Absent fields are omitted.

--domain and --severity combine. An ID not found after filtering fails with
not_found. --limit caps the sorted list. --count prints {"count": n}. Neither works
with an ID, and they cannot be combined.`,
    examples: [`hactl get repairs --severity critical`, `hactl get repairs mqtt/broker_deprecated`],
    idBrief: 'Issue ID in <domain>/<issue_id> form',
    flags: {
      domain: filterFlag('Only issues of this domain, e.g. mqtt', 'domain'),
      severity: {
        kind: 'enum',
        values: ['warning', 'error', 'critical'],
        optional: true,
        brief: 'Only issues of this severity'
      }
    },
    list: async (env, flags) =>
      toRepairs(await env.read('repairIssues')).filter(
        (issue) =>
          (flags.domain === undefined || issue.domain === flags.domain) &&
          (flags.severity === undefined || issue.severity === flags.severity)
      ),
    summary: [
      'id',
      'domain',
      'issueId',
      'severity',
      'isFixable',
      'ignored',
      'created',
      'translationKey',
      'translationPlaceholders'
    ],
    itemLabel: 'repairs issue'
  }
} satisfies KindDefinition<RepairFlags, Repair>);
