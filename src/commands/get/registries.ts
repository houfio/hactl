import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import type { Schema } from '../../json-file.ts';
import {
  areaRegistry,
  floorRegistry,
  labelRegistry,
  toAreas,
  toFloors,
  toLabels
} from '../../resources.ts';
import {
  checkListFlags,
  idParameter,
  listFlags,
  parseResult,
  pick,
  printItems,
  readHa,
  type ListFlags
} from './read.ts';

function registryCommand<R, T extends { readonly id: string }>(
  label: string,
  schema: Schema<R>,
  convert: (registry: R) => readonly T[],
  fields: readonly (keyof T)[],
  details: string
) {
  const kind = label.toLowerCase();
  const command = `config/${kind}_registry/list`;
  const brief = `List ${kind}s, or show one`;
  return buildCommand<ListFlags, [string | undefined], HactlContext>({
    docs: {
      brief,
      fullDescription: `${brief}

Prints a JSON array sorted by "id", or [] if none exist. With an ID, prints one
object or fails with not_found.
Fields: ${fields.map((field) => `"${String(field)}"`).join(', ')}. An ID adds ${details}.
Absent fields are omitted.

--limit caps the list; --count prints {"count": n}. Neither can be used with an ID,
and they cannot be combined.
Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.`
    },
    parameters: {
      flags: { ...listFlags },
      positional: { kind: 'tuple', parameters: [idParameter(`${label} ID`)] }
    },
    async func(flags, id) {
      checkListFlags(flags, id);
      const {
        value: [registry],
        token
      } = await readHa(this, [command]);
      const items = convert(parseResult(schema, registry, command, token));
      printItems(this, items, id, kind, (item) => pick(item, fields), token, flags);
    }
  });
}

export const registryRoutes = {
  areas: registryCommand('Area', areaRegistry, toAreas, ['id', 'name', 'floor'], '"labels"'),
  floors: registryCommand(
    'Floor',
    floorRegistry,
    toFloors,
    ['id', 'name', 'level'],
    '"aliases" and "icon"'
  ),
  labels: registryCommand(
    'Label',
    labelRegistry,
    toLabels,
    ['id', 'name', 'description'],
    '"color" and "icon"'
  )
};
