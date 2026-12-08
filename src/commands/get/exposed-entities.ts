import { buildCommand } from '@stricli/core';
import type { HactlContext } from '../../context.ts';
import { AdminRequiredError, HaCommandError } from '../../errors.ts';
import { parseResult, withHa } from '../../ha.ts';
import { exposedEntities, toExposedEntities } from '../../resources.ts';
import { adminHint } from '../integration.ts';
import { checkListFlags, listFlags, printItems, type ListFlags } from './read.ts';

export const exposedEntitiesCommand = buildCommand<ListFlags, [], HactlContext>({
  docs: {
    brief: 'List entities exposed to voice assistants',
    fullDescription: `List entities exposed to voice assistants

Prints a JSON array sorted by "id": { "id", "assistants" }, or [] if no entity is
exposed. "assistants" holds the sorted assistant names Home Assistant uses, such as
"conversation", "cloud.alexa" and "cloud.google_assistant". Only entities exposed to
at least one assistant are listed.

Reading the exposure list needs an admin token.
--limit caps the list. --count prints {"count": n}. They cannot be combined.

  hactl get exposed-entities`
  },
  parameters: { flags: { ...listFlags } },
  async func(this: HactlContext, flags) {
    checkListFlags(flags, undefined);
    await withHa(this, async ({ session, token, active }) => {
      let data: unknown;
      try {
        data = await session.send('homeassistant/expose_entity/list');
      } catch (error) {
        if (error instanceof HaCommandError && error.haCode === 'unauthorized') {
          throw new AdminRequiredError(
            'Home Assistant refused the exposure list: it needs an admin token',
            adminHint(active)
          );
        }
        throw error;
      }
      const items = toExposedEntities(
        parseResult(exposedEntities, data, 'homeassistant/expose_entity/list', token)
      );
      printItems(this, items, undefined, 'exposed entity', (item) => item, token, flags);
    });
  }
});
