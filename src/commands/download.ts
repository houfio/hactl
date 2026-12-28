import type { Command } from '@commander-js/extra-typings';
import { printJson, type HactlContext } from '../cli/context.ts';
import { page } from '../cli/page.ts';
import { parseDuration } from '../core/window.ts';
import { defaultTimeout, download } from '../operations/download.ts';

export function addDownloadCommand(parent: Command, ctx: HactlContext) {
  parent
    .command('download')
    .summary('Save a camera still, entity picture or media file')
    .argument('<id>', 'Entity ID, or media ID starting with media-source://')
    .configureHelp(
      page({
        notice:
          'Only reads Home Assistant and writes one local file. Files can show private spaces: check before sharing them.',
        examples: [
          'hactl download camera.front_door --output door.jpg',
          'hactl download media_player.living_room --output cover.jpg',
          'hactl download media-source://media_source/local/door.jpg --output door.jpg'
        ],
        details: `A camera gives the still HA returns now, an image entity its current image and any other entity the picture HA shows for it, such as album art or a person's photo. A media ID gives that recording or file. Find media IDs with hactl get media and quote them, as they can contain characters such as | and =.

Open a camera still before relying on it. Some cameras have no still, and HA then returns a placeholder without an error. hactl does not judge what an image shows. Use a recording from hactl get media instead.

To check a snapshot made with hactl call camera.snapshot, save it in HA's media folder. A file saved as /media/door.jpg is normally media-source://media_source/local/door.jpg. Files elsewhere, such as in www, have no media ID.

--thumbnail saves the preview of a media item, often an image for a video. Not every integration gives one: not_found.

Prints { id, path, contentType, bytes }. contentType follows the file's contents for common images and MP4, else what the server says. The file keeps the name you gave it, even if its type differs. Only you can read it.

An existing file fails with conflict and is never replaced. The file is incomplete until the result is printed. A failed or interrupted download removes it.

Live streams, playlists, web pages and empty files fail with download_failed. A file on another server is requested without your HA token. No admin token or SSH needed.

--timeout covers the whole download (default ${defaultTimeout}). A server that sends nothing for 5 minutes ends it earlier.`,
        related:
          'hactl get media to browse recordings and files, hactl get entity to find entities.'
      })
    )
    .requiredOption('--output <file>', 'New file to write, relative to the current directory')
    .option('--thumbnail', 'Save the preview of a media item instead')
    .option(
      '--timeout <duration>',
      `Time to finish (positive whole number with s, m, h or d, default ${defaultTimeout})`,
      (input: string) => ({ ms: parseDuration('--timeout', input), text: input })
    )
    .action(async (id, flags) => {
      printJson(ctx, await download(ctx, id, flags));
    });
}
