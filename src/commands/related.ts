import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../cli/context.ts';
import { printJson } from '../cli/context.ts';
import { NotFoundError, UsageError } from '../core/errors.ts';
import { joinOr } from '../core/util.ts';
import { withHa } from '../ha/http.ts';
import { relatedOf, renameKinds } from '../ha/related.ts';
import { relatedKinds, relatedKindNames } from '../kinds/index.ts';
import type { Kind } from '../kinds/kind.ts';

type RelatedKind = Kind & { readonly related: NonNullable<Kind['related']> };

function parseKind(input: string): RelatedKind {
  const kind = relatedKinds.find((entry) => entry.name === input);
  if (kind === undefined) {
    throw new UsageError(`<kind> must be one of ${relatedKindNames.join(', ')}, not "${input}"`);
  }
  return kind;
}

const kindBrief = `Resource kind: ${joinOr(relatedKindNames)}`;

export const relatedCommand = buildCommand<{}, [RelatedKind, string], HactlContext>({
  docs: {
    brief: 'List resources related to a target',
    fullDescription: `List resources related to a target

Asks Home Assistant which resources relate to <kind> <id> and prints one JSON
object mapping each kind to a sorted array of related IDs. Kinds with nothing
related are omitted. An item with no relations prints {}.
For automation, script and scene give an entity ID in that domain, such as
automation.evening_lights. For integration give a config entry ID from
\`hactl get integrations\`. In the output, "integration" lists config entry IDs
and "domain" lists integration domains such as "hue". An unsupported kind or a
mismatched domain fails usage_error. An unknown ID fails not_found.

  hactl related entity light.kitchen
  hactl related device 3b85b62854284a0891d755d769367098
  hactl related automation automation.evening_lights`
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: kindBrief,
          placeholder: 'kind',
          parse: parseKind
        },
        { brief: 'Resource ID to inspect', placeholder: 'id', parse: String }
      ]
    }
  },
  async func(_flags, kind, id) {
    kind.related.checkId?.(id);
    await withHa(this, async ({ session, read }) => {
      if (!(await kind.related.ids({ session, read })).has(id)) {
        throw new NotFoundError(`${kind.name} "${id}" does not exist`);
      }
      const related = renameKinds(await relatedOf(session, kind.related.itemType ?? kind.name, id));
      printJson(
        this,
        Object.fromEntries(Object.entries(related).filter(([, ids]) => ids.length > 0))
      );
    });
  }
});
