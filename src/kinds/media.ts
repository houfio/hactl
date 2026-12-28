import { HaCommandError, HaError, UsageError } from '../core/errors.ts';
import type { ListFlags } from '../core/list.ts';
import { compact } from '../core/util.ts';
import { browseMedia, mediaScheme } from '../ha/media.ts';
import type { mediaFolder } from '../ha/schemas.ts';
import { type KindDefinition, defineKind } from './kind.ts';

type RawItem = Omit<typeof mediaFolder.infer, 'children' | 'not_shown'>;

const toItem = (item: RawItem) =>
  compact({
    id: item.media_content_id,
    title: item.title,
    type: item.media_class,
    playable: item.can_play || undefined,
    expandable: item.can_expand || undefined
  });

export const media = defineKind({
  name: 'media' as const,
  get: {
    brief: 'List media sources, or open a folder of recordings and files',
    help: `Without an ID, prints a JSON array of the media sources HA offers. With an ID, prints that folder: its own fields plus "children", and "notShown" with the number of items HA hides. Both keep HA's order. Fields: "id", "title", "type", "playable" and "expandable" (only when true). An item can be both.

To find a recording, start without an ID and open each "expandable" item by its "id" until you reach a "playable" one. Quote IDs, as they can contain characters such as | and =. Save an item with hactl download <id> --output <file>.

Files in HA's media folder are under media-source://media_source. "type" is HA's own label and can be wrong. "playable" does not promise a file: some integrations only offer a stream.

An ID that HA cannot open fails with ha_error. HA does not say whether the item is missing or is a file. An ID in another form fails with usage_error. HA gets up to 60 seconds to answer, as integrations can ask a recorder or cloud service first. No admin token or SSH needed.`,
    examples: ['hactl get media', 'hactl get media media-source://media_source'],
    idBrief: 'Media ID starting with media-source://',
    check(_flags, id) {
      if (id !== undefined && !id.startsWith(mediaScheme))
        throw new UsageError(
          `"${id}" is not a media ID starting with ${mediaScheme}`,
          'Find IDs with `hactl get media`.'
        );
    },
    list: async ({ session }) => ((await browseMedia(session)).children ?? []).map(toItem),
    summary: ['id', 'title', 'type', 'playable', 'expandable'],
    async one({ session }, id) {
      try {
        const folder = await browseMedia(session, id);
        return {
          ...toItem(folder),
          ...(folder.not_shown && { notShown: folder.not_shown }),
          children: (folder.children ?? []).map(toItem)
        };
      } catch (error) {
        if (!(error instanceof HaCommandError) || error.haCode !== 'browse_media_failed')
          throw error;
        throw new HaError(
          error.message,
          'If this is a file, save it with `hactl download`. Otherwise open its parent folder with `hactl get media`.'
        );
      }
    }
  }
} satisfies KindDefinition<ListFlags, ReturnType<typeof toItem>>);
