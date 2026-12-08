import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { withHa } from '../../ha.ts';
import { toAreas, toDevices } from '../../resources.ts';
import {
  checkListFlags,
  filterFlag,
  findById,
  idParameter,
  listFlags,
  pick,
  printItems,
  type ListFlags
} from './read.ts';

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

Recognizable secrets print as REDACTED. Others may not.

  hactl get devices --area kitchen`
  },
  parameters: {
    flags: { area: filterFlag('Only devices in this area', 'id'), ...listFlags },
    positional: { kind: 'tuple', parameters: [idParameter('Device ID')] }
  },
  async func(flags, id) {
    checkListFlags(flags, id);
    await withHa(this, async ({ read, token }) => {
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
        token,
        flags
      );
    });
  }
});
