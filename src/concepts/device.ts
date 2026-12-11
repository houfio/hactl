import { buildCommand } from '@stricli/core';
import { registryAdapter } from '../apply/registry-item.ts';
import type { HactlContext } from '../cli/context.ts';
import {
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
import { withHa } from '../ha/http.ts';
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

  hactl get devices --area kitchen`
  },
  parameters: {
    flags: { area: filterFlag('Only devices in this area', 'id'), ...listFlags },
    positional: { kind: 'tuple', parameters: [idParameter('Device ID')] }
  },
  async func(flags, id) {
    checkListFlags(flags, id);
    await withHa(this, async ({ read }) => {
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
