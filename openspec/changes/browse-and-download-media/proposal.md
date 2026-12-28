# Proposal

## Why

Home Assistant holds images, recordings and other media that hactl can neither find nor retrieve. People and agents therefore cannot inspect them without another tool.

## What Changes

- Add `hactl get media [id]` to browse the media sources Home Assistant offers.
- Add `hactl download <id> --output <file>` to save an entity's current picture or a media item.
- Add `--thumbnail` to save a media item's preview, with `--folder` for integrations that only give previews in a listing.
- Support files on other servers without sending them the Home Assistant token.
- Refuse streams and non-media answers, never overwrite files and leave nothing behind after a failure.

Out of scope: uploading, deleting, searching or converting media, recording streams and backups.

## Capabilities

### New Capabilities

- `downloads`: Save files that Home Assistant offers safely to the local machine.

### Modified Capabilities

- `resources`: Browse media as a resource kind.
- `cli`: Classify `download` as changing only local state.

## Impact

Adds a resource kind, a command and byte responses to the HTTP client. Media commands get a longer reply limit, and `download_failed` covers more than the release binary. No new dependencies, SSH or admin token, and no changes to contexts or the sync lock.
