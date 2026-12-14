# Spec Delta

## ADDED Requirements

### Requirement: Generated header line
For kinds that define a header, every file `sync pull` writes SHALL start with one line `# hactl: <text>` describing the live item, unless the kind has no text for that item. The text SHALL be a single line: control characters become spaces, runs of whitespace collapse to one and the ends are trimmed. Kinds without a header SHALL get no such line. The header SHALL NOT affect the file form, the lock hash or push.

#### Scenario: Pulled device file starts with its header
- **GIVEN** HA has a device with manufacturer `Acme`, model `X1 Lamp`, name `Desk lamp` and identifiers from `zha`
- **WHEN** the user runs `hactl sync pull device <id>`
- **THEN** the first line of `devices/<id>.yaml` is `# hactl: Acme X1 Lamp, Desk lamp (zha)` and the lock hash equals the hash of the file form without it

#### Scenario: Kind without a header
- **WHEN** the user runs `hactl sync pull automation evening_lights`
- **THEN** `automations/evening_lights.yaml` has no `# hactl:` line

#### Scenario: Header text with a line break
- **GIVEN** a device whose name holds a newline
- **WHEN** the user pulls it
- **THEN** the header is one line with the newline replaced by a space

#### Scenario: Push ignores the header
- **GIVEN** a locked device file whose `# hactl:` line was edited by hand and whose fields match HA
- **WHEN** the user runs `hactl sync push`
- **THEN** the device is a noop

### Requirement: Device header text
The device header text SHALL be built from the live device, leaving out each missing part: manufacturer and model joined by a space, then a comma and HA's own device name (not the user-set name), then the sorted integration domains of its identifiers in parentheses, joined by `, `. A device with neither manufacturer, model nor HA name SHALL get no header.

#### Scenario: User-renamed device
- **GIVEN** a device with HA name `Desk lamp` that the user renamed to `Reading light`
- **WHEN** the user pulls it
- **THEN** the header shows `Desk lamp` and the file's `name` is `Reading light`

#### Scenario: Missing parts
- **GIVEN** a device with HA name `Backup` and no manufacturer, model or identifiers
- **WHEN** the user pulls it
- **THEN** the header is `# hactl: Backup`

#### Scenario: Nothing to describe
- **GIVEN** a device without manufacturer, model and HA name
- **WHEN** the user pulls it
- **THEN** its file has no `# hactl:` line

### Requirement: Header refresh on matching files
For kinds that define a header, when a file matches the live item, pull SHALL bring only its first line in line with the current header: replace a first line starting with `# hactl:` that differs, remove it when there is no header, and insert the header above the first line when that line does not start with `# hactl:`. Every other byte SHALL stay unchanged. Files with local edits SHALL keep their header as is.

#### Scenario: Stale header replaced
- **GIVEN** a locked device file matches HA, holds user comments, and its first line is `# hactl: Acme X1 Lamp, Old name (zha)` while HA now names the device `Desk lamp`
- **WHEN** the user runs `hactl sync pull`
- **THEN** only the first line changes, to `# hactl: Acme X1 Lamp, Desk lamp (zha)`, and the user comments and formatting are unchanged

#### Scenario: Header inserted above a user comment
- **GIVEN** a locked device file matches HA and starts with the user comment `# under the desk`
- **WHEN** the user runs `hactl sync pull`
- **THEN** the device header is inserted as the first line and `# under the desk` follows it unchanged

#### Scenario: Current header left alone
- **GIVEN** a locked device file matches HA and starts with its current header
- **WHEN** the user runs `hactl sync pull`
- **THEN** the file is byte-for-byte unchanged

#### Scenario: Edited file keeps its header
- **GIVEN** a locked device file with local edits and a stale header
- **WHEN** the user runs `hactl sync pull`
- **THEN** the file is unchanged and listed in `skipped`

## MODIFIED Requirements

### Requirement: Pull leaves matching files untouched
When a workspace file already matches the live item, pull SHALL NOT rewrite it, so its bytes, comments and formatting stay as they are, and SHALL record the live hash in the lock. The only exception is the first line of a file whose kind defines a header, as "Header refresh on matching files" describes.

#### Scenario: Comment survives a pull
- **GIVEN** `automations/evening_lights.yaml` matches HA and holds a comment
- **WHEN** the user runs `hactl sync pull`
- **THEN** the file is byte-for-byte unchanged

#### Scenario: hactl line in a kind without a header
- **GIVEN** `automations/evening_lights.yaml` matches HA and starts with `# hactl: notes`
- **WHEN** the user runs `hactl sync pull`
- **THEN** the file is byte-for-byte unchanged
