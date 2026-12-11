import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../cli/context.ts';
import { printJson } from '../cli/context.ts';
import { optionalRead, pick } from '../cli/list.ts';
import { isUnhealthyEntry, toIntegrations } from '../concepts/integration.ts';
import { toServices } from '../concepts/service.ts';
import { withHa } from '../ha/http.ts';

export const overviewCommand = buildCommand<{}, [], HactlContext>({
  docs: {
    brief: 'Print a read-only summary of the instance',
    fullDescription: `Print a read-only summary of the instance

One JSON object: "version" and "state", "counts" of entities (with a state),
devices, areas, floors, labels and services, "domains" (each entity domain with
its "total" and, when nonzero, "unavailable" and "unknown" state counts, sorted
by domain), "unhealthyIntegrations" (config entries not loaded and not manually
disabled, sorted by ID, with "id", "domain", "title", "state" and "reason" when
available) and "repairs" ("total" non-ignored issues plus "bySeverity" when any
exist, unstated severity counts as warning).

If Home Assistant refuses a read or reports it missing or unsupported, that
section is omitted and "unavailable" lists "integrations" and/or "repairs".
Any other read error stops the command. Unavailable entity IDs:
\`hactl get entities --state unavailable\`; error lines: \`hactl logs\`.`
  },
  parameters: {},
  async func() {
    await withHa(this, async ({ read }) => {
      const unavailable = new Set<string>();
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
        ...(unavailable.size === 0 ? {} : { unavailable: [...unavailable].sort() })
      };
      printJson(this, overview);
    });
  }
});
