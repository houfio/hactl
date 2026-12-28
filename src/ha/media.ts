import { parseResult } from './http.ts';
import { mediaFolder, resolvedMedia } from './schemas.ts';
import type { HaSession } from './websocket.ts';

export const mediaScheme = 'media-source://';

/** Opens a media item, or the list of sources without an ID. */
export async function browseMedia(session: HaSession, id?: string) {
  const command = 'media_source/browse_media';
  const parameters = id === undefined ? {} : { media_content_id: id };
  return parseResult(mediaFolder, await session.send(command, parameters), command);
}

export async function resolveMedia(session: HaSession, id: string) {
  const command = 'media_source/resolve_media';
  return parseResult(resolvedMedia, await session.send(command, { media_content_id: id }), command);
}
