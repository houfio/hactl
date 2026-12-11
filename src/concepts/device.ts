import { buildCommand } from '@stricli/core';
import { registryAdapter } from '../apply/registry-item.ts';
import type { HactlContext } from '../cli/context.ts';
import { printJson } from '../cli/context.ts';
import { NotFoundError } from '../cli/errors.ts';
import {
  checkDiagnosticsFlags,
  checkListFlags,
  filterFlag,
  findById,
  idParameter,
  listFlags,
  pick,
  printItems,
  type ListFlags
} from '../cli/list.ts';
import { byId, compact, flag } from '../cli/util.ts';
import { getDiagnostics, withHa } from '../ha/http.ts';
import type { deviceRegistry } from '../ha/schemas.ts';
import { toAreas } from './area.ts';
import type { Concept } from './index.ts';

export interface Device {
  readonly id: string;
  readonly name?: string;
  readonly area?: string;
  readonly manufacturer?: string;
  readonly model?: string;
  readonly integrations: readonly string[];
  readonly labels?: readonly string[];
  readonly disabled?: true;
  readonly via?: string;
  readonly entryType?: string;
}

export function toDevices(registry: typeof deviceRegistry.infer): Device[] {
  return registry
    .map((device) =>
      compact({
        id: device.id,
        name: device.name_by_user ?? device.name ?? undefined,
        area: device.area_id ?? undefined,
        manufacturer: device.manufacturer ?? undefined,
        model: device.model ?? undefined,
        integrations: [...new Set((device.identifiers ?? []).map(([domain]) => domain))].sort(),
        labels: device.labels,
        disabled: flag(device.disabled_by),
        via: device.via_device_id ?? undefined,
        entryType: device.entry_type ?? undefined
      })
    )
    .sort(byId);
}

/** Entities with a state, plus registry-only ones when `all` is set. */

interface DeviceFlags extends ListFlags {
  readonly area?: string;
  readonly diagnostics?: boolean;
}

export const devicesCommand = buildCommand<DeviceFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List devices, or show one',
    fullDescription: `List devices, or show one

Prints a JSON array of devices sorted by "id", or [] if none match. With an ID, prints
one object or fails with not_found. Disabled devices are listed.
Fields: "id", "name", "area", "manufacturer", "model", "integrations" (sorted domains
from the device's identifiers), "via" (the parent device's ID, for one behind a
bridge) and "entryType" (e.g. "service"). Unavailable fields are omitted. An ID adds
"labels" when available and "disabled": true if the device is disabled.

--area keeps devices assigned to that area. An unknown area fails with not_found.
--limit caps the list. --count prints {"count": n} for all matches. Neither can be used
with an ID, and they cannot be combined.

--diagnostics needs a device ID and prints a JSON array with one
{ "entry", "domain", "diagnostics" } item, sorted by entry, per config entry of
the device that offers device diagnostics — each diagnostics download as Home
Assistant returns it, unredacted beyond what the integration itself redacts.
The read needs an admin token, can be several megabytes, and fails with
not_found when no entry of the device offers device diagnostics.

  hactl get devices --area kitchen
  hactl get devices 3f9c0b7e1a2d4c5e8f6a7b8c9d0e1f2a --diagnostics`
  },
  parameters: {
    flags: {
      area: filterFlag('Only devices in this area', 'id'),
      diagnostics: {
        kind: 'boolean',
        optional: true,
        brief: "Print the device's diagnostics downloads (admin token, needs an ID)"
      },
      ...listFlags
    },
    positional: { kind: 'tuple', parameters: [idParameter('Device ID')] }
  },
  async func(flags, id) {
    checkListFlags(flags, id);
    checkDiagnosticsFlags(flags, id, [flags.area]);
    await withHa(this, async ({ read, active }) => {
      if (flags.diagnostics === true) {
        const [registry, entries, offered] = await Promise.all([
          read('deviceRegistry'),
          read('configEntries'),
          read('diagnostics')
        ]);
        const device = registry.find((candidate) => candidate.id === id);
        if (device === undefined) {
          throw new NotFoundError(`device "${id}" does not exist`);
        }
        const domainOf = new Map(entries.map((entry) => [entry.entry_id, entry.domain]));
        const handlers = new Map(offered.map((item) => [item.domain, item.handlers]));
        const wanted = (device.config_entries ?? [])
          .map((entry) => ({ entry, domain: domainOf.get(entry) }))
          .filter(
            (item): item is { entry: string; domain: string } =>
              item.domain !== undefined && handlers.get(item.domain)?.device === true
          )
          .sort((a, b) => a.entry.localeCompare(b.entry));
        if (wanted.length === 0) {
          throw new NotFoundError(`device "${id}" offers no diagnostics`);
        }
        printJson(
          this,
          await Promise.all(
            wanted.map(async ({ entry, domain }) => ({
              entry,
              domain,
              diagnostics: await getDiagnostics(this.fetch, active, entry, device.id)
            }))
          )
        );
        return;
      }
      const [registry, areas] = await Promise.all([read('deviceRegistry'), read('areaRegistry')]);
      if (flags.area !== undefined) {
        findById(toAreas(areas), flags.area, 'area');
      }
      const devices = toDevices(registry).filter(
        (device) => flags.area === undefined || device.area === flags.area
      );
      printItems(
        this,
        devices,
        id,
        'device',
        (device) =>
          pick(device, [
            'id',
            'name',
            'area',
            'manufacturer',
            'model',
            'integrations',
            'via',
            'entryType'
          ]),
        flags
      );
    });
  }
});

export const device: Concept = {
  name: 'device',
  plural: 'devices',
  get: devicesCommand,
  apply: { adapter: registryAdapter('device'), order: 9 }
};
