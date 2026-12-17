import { optionalRead, pick } from '../core/list.ts';
import { withHa, type ConnectionEnv } from '../ha/http.ts';
import { isUnhealthyEntry, toIntegrations } from '../kinds/integration.ts';
import { toServices } from '../kinds/service.ts';

export async function overview(deps: ConnectionEnv) {
  return withHa(deps, async ({ read }) => {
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

    const result = {
      ...pick(config, ['version', 'state']),
      counts: {
        entities: current.length,
        devices: devices.length,
        areas: areas.length,
        floors: floors.length,
        labels: labels.length,
        services: toServices(svcs).length,
        pendingUpdates: current.filter(
          (row) => row.entity_id.startsWith('update.') && row.state === 'on'
        ).length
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
    return result;
  });
}
