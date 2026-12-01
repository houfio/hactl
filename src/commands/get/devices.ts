import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { deviceRegistry, toDevices } from '../../resources.ts';
import { filterFlag, idParameter, parseResult, pick, printItems, readHa } from './read.ts';

const command = 'config/device_registry/list';

export const devicesCommand = buildCommand<
  { readonly area?: string },
  [string | undefined],
  HactlContext
>({
  docs: { brief: 'List devices, or show one' },
  parameters: {
    flags: { area: filterFlag('Only devices in this area', 'id') },
    positional: { kind: 'tuple', parameters: [idParameter('Device id')] }
  },
  async func(flags, id) {
    const [registry] = await readHa(this, [command]);
    const devices = toDevices(parseResult(deviceRegistry, registry, command)).filter(
      (device) => flags.area === undefined || device.area === flags.area
    );
    printItems(this, devices, id, 'device', (device) =>
      pick(device, ['id', 'name', 'area', 'manufacturer', 'model'])
    );
  }
});
