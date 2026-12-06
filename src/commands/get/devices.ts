import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { areaRegistry, deviceRegistry, toAreas, toDevices } from '../../resources.ts';
import {
  checkListFlags,
  filterFlag,
  findById,
  idParameter,
  listFlags,
  parseResult,
  pick,
  printItems,
  readHa,
  type ListFlags
} from './read.ts';

const commands = ['config/device_registry/list', 'config/area_registry/list'] as const;

interface DeviceFlags extends ListFlags {
  readonly area?: string;
}

export const devicesCommand = buildCommand<DeviceFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List devices, or show one',
    fullDescription: `List devices, or show one

Prints a JSON array of devices sorted by "id", or [] if none match. With an ID, prints
one object or fails with not_found. The list includes disabled devices.
Fields: "id", "name", "area", "manufacturer", "model" and "integrations" (sorted domains
from the device's identifiers). Unavailable fields are omitted. An ID adds "labels" when
available and "disabled": true if the device is disabled.

--area keeps devices assigned to that area. An unknown area fails with not_found.
--limit caps the list; --count prints {"count": n} for all matches. Neither can be used
with an ID, and they cannot be combined.

Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.

Replace kitchen with an area ID from your instance.

  hactl get devices --area kitchen`
  },
  parameters: {
    flags: { area: filterFlag('Only devices in this area', 'id'), ...listFlags },
    positional: { kind: 'tuple', parameters: [idParameter('Device ID')] }
  },
  async func(flags, id) {
    checkListFlags(flags, id);
    const {
      value: [registry, areas],
      token
    } = await readHa(this, commands);
    if (flags.area !== undefined) {
      findById(toAreas(parseResult(areaRegistry, areas, commands[1], token)), flags.area, 'area');
    }
    const devices = toDevices(parseResult(deviceRegistry, registry, commands[0], token)).filter(
      (device) => flags.area === undefined || device.area === flags.area
    );
    printItems(
      this,
      devices,
      id,
      'device',
      (device) => pick(device, ['id', 'name', 'area', 'manufacturer', 'model', 'integrations']),
      token,
      flags
    );
  }
});
