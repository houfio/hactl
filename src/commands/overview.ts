import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../context.ts';
import { printJson } from '../context.ts';
import { withHa } from '../ha.ts';
import { redactData } from '../redact.ts';
import { isUnhealthyEntry, toIntegrations, toServices } from '../resources.ts';
import { listFlags, optionalRead, pick } from './get/read.ts';
import { coreLogTail } from './logs.ts';

const defaultLimit = 25;
const errorLines = /\b(?:ERROR|WARNING)\b/;

interface OverviewFlags {
  readonly limit?: number;
}

export const overviewCommand = buildCommand<OverviewFlags, [], HactlContext>({
  docs: {
    brief: 'Print a read-only summary of the instance',
    fullDescription: `Print a read-only summary of the instance

One JSON object: "version" and "state", "counts" of entities (with a state), devices,
areas, floors, labels and services, "domains" (each entity domain with its "total" and,
when nonzero, "unavailable" and "unknown" state counts, sorted by domain),
"unhealthyIntegrations" (config entries not loaded and not manually disabled, sorted by
ID, with "id", "domain", "title", "state" and "reason" when available), "repairs"
("total" non-ignored issues plus "bySeverity" when any exist; unstated severity counts
as warning), "unavailableEntities" (sorted IDs of entities in state "unavailable") and
"recentErrors" (Core log lines containing ERROR or WARNING, oldest first).
--limit keeps the first n unavailable IDs and the last n error lines (default ${defaultLimit}).

Only reads: it changes nothing and needs no SSH. If Home Assistant refuses the config
entries, repairs or Core log read, or reports it missing or unsupported, that section is
omitted. "unavailable" lists "integrations", "repairs" and/or "logs" when omitted; the Core
log needs an admin token. Any other read error stops the command. Use \`hactl diagnose\`
for details of one entity, device or integration.

Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.`
  },
  parameters: {
    flags: {
      limit: {
        ...listFlags.limit,
        brief: `Cap unavailableEntities and recentErrors (positive whole number, default ${defaultLimit})`
      }
    }
  },
  async func(flags) {
    const limit = flags.limit ?? defaultLimit;
    await withHa(this, async ({ session, token, read }) => {
      const unavailable = new Set<string>();
      const logLines = optionalRead(unavailable, 'logs', () =>
        coreLogTail(session, undefined, token)
      );
      const [config, current, devices, areas, floors, labels, svcs, entries, issues] =
        await Promise.all([
          read('coreConfig'),
          read('states'),
          read('deviceRegistry'),
          read('areaRegistry'),
          read('floorRegistry'),
          read('labelRegistry'),
          read('services'),
          optionalRead(unavailable, 'integrations', () => read('configEntries')),
          optionalRead(unavailable, 'repairs', () => read('repairIssues'))
        ] as const);
      const log = await logLines;

      const byDomain = new Map<string, { total: number; unavailable: number; unknown: number }>();
      for (const { entity_id: entityId, state } of current) {
        const key = entityId.slice(0, entityId.indexOf('.'));
        const bucket = byDomain.get(key) ?? { total: 0, unavailable: 0, unknown: 0 };
        bucket.total += 1;
        if (state === 'unavailable') {
          bucket.unavailable += 1;
        } else if (state === 'unknown') {
          bucket.unknown += 1;
        }
        byDomain.set(key, bucket);
      }
      const domains = [...byDomain.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([domain, bucket]) => {
          const entry: { domain: string; total: number; unavailable?: number; unknown?: number } = {
            domain,
            total: bucket.total
          };
          if (bucket.unavailable > 0) {
            entry.unavailable = bucket.unavailable;
          }
          if (bucket.unknown > 0) {
            entry.unknown = bucket.unknown;
          }
          return entry;
        });

      const severities = new Map<string, number>();
      let repairs: { total: number; bySeverity?: Record<string, number> } | undefined;
      if (issues !== undefined) {
        const activeIssues = issues.issues.filter((issue) => issue.ignored !== true);
        for (const issue of activeIssues) {
          const severity = issue.severity ?? 'warning';
          severities.set(severity, (severities.get(severity) ?? 0) + 1);
        }
        repairs =
          activeIssues.length === 0
            ? { total: 0 }
            : {
                total: activeIssues.length,
                bySeverity: Object.fromEntries(
                  [...severities.entries()].sort(([a], [b]) => a.localeCompare(b))
                )
              };
      }

      const overview = {
        ...pick(config, ['version', 'state']),
        counts: {
          entities: current.length,
          devices: devices.length,
          areas: areas.length,
          floors: floors.length,
          labels: labels.length,
          services: toServices(svcs).length
        },
        domains,
        ...(entries === undefined
          ? {}
          : {
              unhealthyIntegrations: toIntegrations(entries.filter(isUnhealthyEntry)).map((entry) =>
                pick(entry, ['id', 'domain', 'title', 'state', 'reason'])
              )
            }),
        ...(repairs === undefined ? {} : { repairs }),
        unavailableEntities: current
          .filter((entry) => entry.state === 'unavailable')
          .map((entry) => entry.entity_id)
          .sort()
          .slice(0, limit),
        ...(log === undefined
          ? {}
          : { recentErrors: log.filter((line) => errorLines.test(line)).slice(-limit) }),
        ...(unavailable.size === 0 ? {} : { unavailable: [...unavailable].sort() })
      };
      printJson(this, redactData(overview, token));
    });
  }
});
