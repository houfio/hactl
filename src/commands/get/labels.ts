import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { labelRegistry, toLabels } from '../../resources.ts';
import { idParameter, parseResult, pick, printItems, readHa } from './read.ts';

const command = 'config/label_registry/list';

export const labelsCommand = buildCommand<{}, [string | undefined], HactlContext>({
  docs: {
    brief: 'List labels, or show one',
    fullDescription: `List labels, or show one

Fields: "id", "name", "description". An id adds "color" and "icon".
Credentials are printed as REDACTED; a secret without a recognizable name or shape cannot be
caught.`
  },
  parameters: { positional: { kind: 'tuple', parameters: [idParameter('Label id')] } },
  async func(_flags, id) {
    const {
      value: [registry],
      token
    } = await readHa(this, [command]);
    printItems(
      this,
      toLabels(parseResult(labelRegistry, registry, command, token)),
      id,
      'label',
      (label) => pick(label, ['id', 'name', 'description']),
      token
    );
  }
});
