import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { printJson } from '../../context.ts';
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
  applyLimit,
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

Fields: ${fields.map((field) => `"${String(field)}"`).join(', ')}. An id adds ${details}.
--limit caps the sorted list; --count prints {"count": n}. Neither can be used with an id,
and they cannot be combined.
Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.`
    },
    parameters: {
      flags: { ...listFlags },
      positional: { kind: 'tuple', parameters: [idParameter(`${label} id`)] }
    },
    async func(flags, id) {
      checkListFlags(flags, id);
      const {
        value: [registry],
        token
      } = await readHa(this, [command]);
      const items = convert(parseResult(schema, registry, command, token));
      if (flags.count === true) {
        printJson(this, { count: items.length });
        return;
      }
      printItems(
        this,
        applyLimit(items, flags.limit),
        id,
        kind,
        (item) => pick(item, fields),
        token
      );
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
