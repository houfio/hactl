import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { withHa, type ReadResult } from '../../ha.ts';
import { toAreas, toFloors, toLabels } from '../../resources.ts';
import {
  checkListFlags,
  idParameter,
  listFlags,
  pick,
  printItems,
  type ListFlags
} from './read.ts';

type RegistryName = 'areaRegistry' | 'floorRegistry' | 'labelRegistry';

function registryCommand<N extends RegistryName, T extends { readonly id: string }>(
  label: string,
  name: N,
  convert: (registry: ReadResult<N>) => readonly T[],
  fields: readonly (keyof T)[],
  details: string
) {
  const kind = label.toLowerCase();
  const brief = `List ${kind}s, or show one`;
  return buildCommand<ListFlags, [string | undefined], HactlContext>({
    docs: {
      brief,
      fullDescription: `${brief}

Prints a JSON array sorted by "id", or [] if none exist. With an ID, prints one
object or fails with not_found.
Fields: ${fields.map((field) => `"${String(field)}"`).join(', ')}. An ID adds ${details}.
Absent fields are omitted.

--limit caps the list. --count prints {"count": n}. Neither can be used with an ID,
and they cannot be combined.
Recognizable secrets print as REDACTED. Others may not.`
    },
    parameters: {
      flags: { ...listFlags },
      positional: { kind: 'tuple', parameters: [idParameter(`${label} ID`)] }
    },
    async func(flags, id) {
      checkListFlags(flags, id);
      await withHa(this, async ({ read, token }) => {
        const items = convert(await read(name));
        printItems(this, items, id, kind, (item) => pick(item, fields), token, flags);
      });
    }
  });
}

export const registryRoutes = {
  areas: registryCommand(
    'Area',
    'areaRegistry',
    toAreas,
    ['id', 'name', 'floor'],
    '"labels", "aliases" and "icon"'
  ),
  floors: registryCommand(
    'Floor',
    'floorRegistry',
    toFloors,
    ['id', 'name', 'level'],
    '"aliases" and "icon"'
  ),
  labels: registryCommand(
    'Label',
    'labelRegistry',
    toLabels,
    ['id', 'name', 'description'],
    '"color" and "icon"'
  )
};
