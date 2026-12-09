import { buildCommand } from '@stricli/core';
import { printJson, type HactlContext } from '../../context.ts';
import { NotFoundError } from '../../errors.ts';
import { withHa } from '../../ha.ts';
import { helperDomains, listHelpers, parseHelperId } from '../../helpers.ts';
import { redactData } from '../../redact.ts';
import { compact } from '../../resources.ts';
import { checkListFlags, listFlags, type ListFlags } from './read.ts';

export const helpersCommand = buildCommand<ListFlags, [string | undefined], HactlContext>({
  docs: {
    brief: 'List helpers, or show one UI-created helper',
    fullDescription: `List helpers, or show one UI-created helper

Without an id, prints a JSON array of helpers of the domains ${helperDomains.join(
      ', '
    )}, sorted by "id" (<domain>.<id>): { "id", "entity", "name", "hash" }. "hash" is the
SHA-256 of the stored settings' canonical JSON; YAML-defined helpers appear without
"hash" and cannot be written with \`hactl apply helper\`. "entity" is the entity
Home Assistant attaches to the helper.

--limit caps the sorted list. --count prints {"count": n}. Neither works with an id,
and they cannot be combined.

With <domain>.<id>, prints { "id", "entity", "hash", "config" } for a UI-created
helper: "config" is the stored settings object without "id". A missing or
YAML-defined id fails with not_found.

Pass "hash" as --if-hash <sha256> to \`hactl apply helper <domain>.<id>\`.

Recognizable secrets print as REDACTED. Others may not, so review the output
before sharing it.

  hactl get helpers
  hactl get helpers input_number.target_temp`
  },
  parameters: {
    flags: { ...listFlags },
    positional: {
      kind: 'tuple',
      parameters: [
        {
          brief: 'Helper id <domain>.<id> from `hactl get helpers`',
          placeholder: 'id',
          parse: String,
          optional: true
        }
      ]
    }
  },
  async func(this: HactlContext, flags, id) {
    checkListFlags(flags, id);
    await withHa(this, async ({ session, token }) => {
      const value = await (async () => {
        const helpers = await listHelpers(session, token);
        if (id === undefined) {
          if (flags.count === true) {
            return { count: helpers.length };
          }
          const items = helpers.map((helper) =>
            compact({
              id: helper.id,
              entity: helper.entity,
              name: helper.name,
              hash: helper.yaml ? undefined : helper.hash
            })
          );
          return flags.limit === undefined ? items : items.slice(0, flags.limit);
        }
        const entry =
          parseHelperId(id) === undefined
            ? undefined
            : helpers.find((helper) => helper.id === id && !helper.yaml);
        if (entry === undefined) {
          throw new NotFoundError(`helper "${id}" does not exist`);
        }
        return compact({
          id: entry.id,
          entity: entry.entity,
          hash: entry.hash,
          config: entry.settings
        });
      })();
      printJson(this, redactData(value, token));
    });
  }
});
