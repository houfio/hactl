import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { floorRegistry, toFloors } from '../../resources.ts';
import { idParameter, parseResult, pick, printItems, readHa } from './read.ts';

const command = 'config/floor_registry/list';

export const floorsCommand = buildCommand<{}, [string | undefined], HactlContext>({
  docs: {
    brief: 'List floors, or show one',
    fullDescription: `List floors, or show one

Fields: "id", "name", "level". An id adds "aliases" and "icon".
Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.`
  },
  parameters: { positional: { kind: 'tuple', parameters: [idParameter('Floor id')] } },
  async func(_flags, id) {
    const {
      value: [registry],
      token
    } = await readHa(this, [command]);
    printItems(
      this,
      toFloors(parseResult(floorRegistry, registry, command, token)),
      id,
      'floor',
      (floor) => pick(floor, ['id', 'name', 'level']),
      token
    );
  }
});
