# Spec Delta

## Purpose

Save images, recordings and other files that Home Assistant offers to the local machine, without exposing credentials or replacing existing files.

## ADDED Requirements

### Requirement: Download one file
`hactl download <id> --output <file>` SHALL save one file and print `{ id, path, contentType, bytes }`, with `path` absolute. An ID starting with `media-source://` selects a media item; `<domain>.<object>` selects an entity. Any other ID SHALL fail with `usage_error` before connecting. A missing entity or file SHALL fail with `not_found`. No SSH or admin token is required.

#### Scenario: Stored file
- **GIVEN** a file is stored in the instance's media folder
- **WHEN** downloading its media ID
- **THEN** the local file has exactly the bytes stored on the instance

#### Scenario: Missing media file
- **GIVEN** HA resolves the ID of a file that no longer exists
- **WHEN** downloading it
- **THEN** it fails with `not_found` and creates no file

#### Scenario: Folder that can be played
- **GIVEN** HA resolves a folder to one of its items
- **WHEN** downloading the folder's ID
- **THEN** it saves that item

### Requirement: Entity pictures
For a camera, download SHALL save the still HA returns now, and for an image entity its current image. For any other entity it SHALL save the picture HA shows for it. An entity without one SHALL fail with `not_found` saying so.

#### Scenario: Album art
- **GIVEN** a media player shows a cover hosted by a music service
- **WHEN** downloading the media player's entity ID
- **THEN** it saves the cover

#### Scenario: Entity without a picture
- **WHEN** downloading a sensor that has no picture
- **THEN** it fails with `not_found` naming the missing picture, not a missing entity

### Requirement: Thumbnails
`--thumbnail` SHALL save the preview HA gives for a media item instead of the item. `--folder <id>` SHALL look the preview up in that folder's listing, for integrations that only give it there, and requires `--thumbnail`. Both SHALL fail with `usage_error` before connecting for an entity ID. An item without a preview SHALL fail with `not_found`, with a hint naming `--folder` when it was not used.

#### Scenario: Preview of a recording
- **GIVEN** a recording has a preview
- **WHEN** downloading it with `--thumbnail`
- **THEN** it saves the preview and reports its own `contentType`, not that of the recording

#### Scenario: Preview only in the listing
- **GIVEN** an integration offers recordings only as a stream and previews only in the folder listing
- **WHEN** downloading a recording with `--thumbnail --folder` and the ID of that folder
- **THEN** it saves the preview without starting the stream

### Requirement: Never replace or half-write files
Download SHALL require `--output`, relative to the caller's directory. An existing path SHALL fail with `conflict` and a missing parent folder with `usage_error`, both before connecting. It SHALL never overwrite a file that appears later. A failed or interrupted download SHALL leave no file. Files SHALL be readable by the current user only.

#### Scenario: Existing file
- **WHEN** `--output` names an existing file
- **THEN** it fails with `conflict`, leaves the file unchanged and contacts nothing

#### Scenario: Connection lost halfway
- **WHEN** the connection breaks after part of a recording was received
- **THEN** it fails without printing a result and the output path does not exist

### Requirement: Files on other servers
When HA gives an address on another server, download SHALL fetch it over HTTP or HTTPS without the HA token. A redirect from HA SHALL NOT be followed. Errors SHALL name at most the server, never the full address, as addresses can contain credentials.

#### Scenario: Cloud recording
- **GIVEN** an integration resolves a recording to its cloud service
- **WHEN** downloading it
- **THEN** the request carries no HA token and the file is saved

#### Scenario: Unreachable server
- **GIVEN** HA gives an address that only the instance can reach
- **WHEN** downloading it
- **THEN** it fails with `unreachable` naming that server without its path or query

### Requirement: Only finished media files
Download SHALL fail with `download_failed` for live streams, playlists, empty answers and content that is not an image, video or audio file, without creating a file. For a stream of a camera or image entity the hint SHALL name its entity ID, and otherwise `--thumbnail`.

#### Scenario: Stream-only recording
- **WHEN** HA resolves a recording to a playlist
- **THEN** it fails with `download_failed`, saying that HA only offers a stream

#### Scenario: Login page instead of a file
- **WHEN** a server answers successfully with a web page
- **THEN** it fails with `download_failed` instead of saving the page as an image

### Requirement: Content type from the file
`contentType` SHALL follow the file's own contents for common image formats and MP4, and otherwise the type the server gave. A type that does not match the extension of `--output` SHALL NOT change the file or its name.

#### Scenario: Mislabelled image
- **GIVEN** an image named `.jpg` contains a PNG
- **WHEN** downloading it
- **THEN** `contentType` is `image/png` and the bytes are unchanged

### Requirement: Download time limit
[CLI timeout](../cli/spec.md#requirement-timeout-durations) `--timeout <duration>` (default `5m`) SHALL bound the whole transfer. When it passes, the command SHALL fail with `timeout`. Within it, HA SHALL get up to 60 seconds to look up a media item.

#### Scenario: Endless audio
- **WHEN** a server keeps sending audio without an end
- **THEN** the command fails with `timeout` once the limit passes and leaves no file

### Requirement: Download help
Help SHALL show how to find a media ID and which location makes a stored file a media item. It SHALL explain that some cameras return a placeholder instead of a real still, that hactl does not judge the image, and that recordings can be used instead. It SHALL warn that files can show private spaces.

#### Scenario: Placeholder still
- **WHEN** reading `hactl download --help`
- **THEN** it says to open a camera still before relying on it, and points to `hactl get media` for recordings
