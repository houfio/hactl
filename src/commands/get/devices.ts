import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { areaRegistry, deviceRegistry, toAreas, toDevices } from '../../resources.ts';
import {
  filterFlag,
  findById,
  idParameter,
  parseResult,
  pick,
  printItems,
  readHa
} from './read.ts';

const commands = ['config/device_registry/list', 'config/area_registry/list'] as const;

export const devicesCommand = buildCommand<
  { readonly area?: string },
  [string | undefined],
  HactlContext
>({
  docs: {
    brief: 'List devices, or show one',
    fullDescription: `List devices, or show one

Fields: "id", "name" when available, "area", "manufacturer", "model", "integrations". An id adds
"labels" and "disabled". An unknown --area is not_found.
Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.

  hactl get devices --area kitchen`
  },
  parameters: {
    flags: { area: filterFlag('Only devices in this area', 'id') },
    positional: { kind: 'tuple', parameters: [idParameter('Device id')] }
  },
  async func(flags, id) {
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
      token
    );
  }
});
