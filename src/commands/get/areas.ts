import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { areaRegistry, toAreas } from '../../resources.ts';
import { idParameter, parseResult, pick, printItems, readHa } from './read.ts';

const command = 'config/area_registry/list';

export const areasCommand = buildCommand<{}, [string | undefined], HactlContext>({
  docs: {
    brief: 'List areas, or show one',
    fullDescription: `List areas, or show one

Fields: "id", "name", "floor". An id adds "labels".
Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.`
  },
  parameters: { positional: { kind: 'tuple', parameters: [idParameter('Area id')] } },
  async func(_flags, id) {
    const {
      value: [registry],
      token
    } = await readHa(this, [command]);
    printItems(
      this,
      toAreas(parseResult(areaRegistry, registry, command, token)),
      id,
      'area',
      (area) => pick(area, ['id', 'name', 'floor']),
      token
    );
  }
});
