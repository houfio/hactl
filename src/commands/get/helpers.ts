import { buildCommand } from '@stricli/core';
import { resolveActiveContext } from '../../active.ts';
import { printJson, type HactlContext } from '../../context.ts';
import { NotFoundError } from '../../errors.ts';
import { withHa } from '../../ha.ts';
import { helperDomains, listHelpers, parseHelperId } from '../../kinds/helper.ts';
import { adapters } from '../../kinds/index.ts';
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

Review the output before sharing it.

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
    const active = await resolveActiveContext(this);
    await withHa(
      this,
      async ({ session }) => {
        const value = await (async () => {
          const helpers = await listHelpers(session);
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
          if (parseHelperId(id) !== undefined) {
            const live = await adapters.helper.read({ context: this, active, session }, id);
            if (!live.absent) {
              const helper = live.raw as { entity?: string };
              return compact({ id, entity: helper.entity, hash: live.hash, config: live.form });
            }
          }
          throw new NotFoundError(`helper "${id}" does not exist`);
        })();
        printJson(this, value);
      },
      active
    );
  }
});
