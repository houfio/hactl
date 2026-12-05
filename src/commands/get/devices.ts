import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
import { areaRegistry, deviceRegistry, toAreas, toDevices } from '../../resources.ts';
import {
  applyLimit,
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

Fields: "id", "name" when available, "area", "manufacturer", "model", "integrations". An id adds
"labels" and "disabled". An unknown --area is not_found. --limit caps the sorted list;
--count prints {"count": n} for all matches. Neither can be used with an id, and they
cannot be combined.
Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.

  hactl get devices --area kitchen`
  },
  parameters: {
    flags: { area: filterFlag('Only devices in this area', 'id'), ...listFlags },
    positional: { kind: 'tuple', parameters: [idParameter('Device id')] }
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
    if (flags.count === true) {
      printJson(this, { count: devices.length });
      return;
    }
    printItems(
      this,
      applyLimit(devices, flags.limit),
      id,
      'device',
      (device) => pick(device, ['id', 'name', 'area', 'manufacturer', 'model', 'integrations']),
      token
    );
  }
});
