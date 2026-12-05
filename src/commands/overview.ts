import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../active.ts';
import type { HactlContext } from '../context.ts';
import { printJson } from '../context.ts';
import { redactData } from '../redact.ts';
import {
  areaRegistry,
  configEntries,
  coreConfig,
  deviceRegistry,
  floorRegistry,
  isUnhealthyEntry,
  labelRegistry,
  repairIssues,
  services,
  states,
  toIntegrations,
  toServices
} from '../resources.ts';
import { openHa } from '../ws.ts';
import { optionalRead, parseResult, pick } from './get/read.ts';

const commands = [
  'get_config',
  'get_states',
  'config/device_registry/list',
  'config/area_registry/list',
  'config/floor_registry/list',
  'config/label_registry/list',
  'get_services'
] as const;

export const overviewCommand = buildCommand<{}, [], HactlContext>({
  docs: {
    brief: 'Print a read-only summary of the instance',
    fullDescription: `Print a read-only summary of the instance

One JSON object: "version" and "state", "counts" of entities (with a state), devices,
areas, floors, labels and services, "domains" (each entity domain with its "total" and,
when nonzero, "unavailable" and "unknown" state counts, sorted by domain),
"unhealthyIntegrations" (config entries not loaded and not manually disabled, sorted by
ID, with "id", "domain", "title", "state" and "reason" when available), and "repairs"
("total" non-ignored issues plus "bySeverity" when any exist; unstated severity counts
as warning).

Only reads: it changes nothing and needs no SSH. If reading config entries or repairs is
denied or unsupported, that section is omitted and "unavailable" lists "integrations"
and/or "repairs". Use \`hactl diagnose\` for details of one entity, device or integration.

Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.`
  },
  parameters: {},
  async func() {
    const active = await resolveActiveContext(this);
    const { token } = active;
    const unavailable = new Set<string>();
    const session = await openHa(this.connect, active);
    try {
      const [config, statesResult, devices, areas, floors, labels, svcs, entries, issues] =
        await Promise.all([
          ...commands.map((command) => session.send(command)),
          optionalRead(unavailable, 'integrations', () => session.send('config_entries/get')),
          optionalRead(unavailable, 'repairs', () => session.send('repairs/list_issues'))
        ] as const);
      const current = parseResult(states, statesResult, commands[1], token);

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
        const activeIssues = parseResult(
          repairIssues,
          issues,
          'repairs/list_issues',
          token
        ).issues.filter((issue) => issue.ignored !== true);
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
        ...pick(parseResult(coreConfig, config, commands[0], token), ['version', 'state']),
        counts: {
          entities: current.length,
          devices: parseResult(deviceRegistry, devices, commands[2], token).length,
          areas: parseResult(areaRegistry, areas, commands[3], token).length,
          floors: parseResult(floorRegistry, floors, commands[4], token).length,
          labels: parseResult(labelRegistry, labels, commands[5], token).length,
          services: toServices(parseResult(services, svcs, commands[6], token)).length
        },
        domains,
        ...(entries === undefined
          ? {}
          : {
              unhealthyIntegrations: toIntegrations(
                parseResult(configEntries, entries, 'config_entries/get', token).filter(
                  isUnhealthyEntry
                )
              ).map((entry) => pick(entry, ['id', 'domain', 'title', 'state', 'reason']))
            }),
        ...(repairs === undefined ? {} : { repairs }),
        ...(unavailable.size === 0 ? {} : { unavailable: [...unavailable].sort() })
      };
      printJson(this, redactData(overview, token));
    } finally {
      session.close();
    }
  }
});
