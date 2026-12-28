# Spec Delta

## ADDED Requirements

### Requirement: Browse media
`hactl get media` SHALL list the instance's media sources, and `hactl get media <id>` SHALL print one folder as an object with its `children`. Both SHALL keep HA's order. Items SHALL have `id` and `title`, `type` as HA labels it, and `playable`, `expandable` and `thumbnail` only when true. A folder SHALL add `notShown` when HA hides items. No SSH or admin token is required.

#### Scenario: Find a recording
- **GIVEN** an integration offers a folder with recordings
- **WHEN** following `id` values from `hactl get media` down to that folder
- **THEN** each recording is listed in HA's order with the `id` that `hactl download` takes

#### Scenario: Both a file and a folder
- **WHEN** HA offers an item that can be opened as a folder and played
- **THEN** it has both `expandable: true` and `playable: true`

#### Scenario: Unfamiliar integration
- **WHEN** a custom integration provides a media source
- **THEN** it is listed and browsed like any other

### Requirement: Media browsing failures
An ID that does not start with `media-source://` SHALL fail with `usage_error` before connecting. When HA cannot open an ID as a folder, the command SHALL fail with `ha_error` carrying HA's message, because HA does not say whether the item is missing or is a file. The hint SHALL name `hactl download` and browsing from the parent folder. Preview addresses SHALL NOT be printed. HA SHALL get up to 60 seconds to answer, as integrations can query a recorder or cloud service first.

#### Scenario: Browse a file
- **WHEN** running `hactl get media` with the ID of an image file
- **THEN** it fails with `ha_error`, prints nothing on standard output and points to `hactl download`
