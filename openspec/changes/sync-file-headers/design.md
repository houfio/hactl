# Design

## Context

`hactl sync pull` writes a file by serializing the live file form (`serializeForm` in `src/commands/sync.ts`) in two places: a fresh or forced write, and moving a renamed entity. A file whose parsed form already hashes to the live hash is left untouched. Lock hashes come from the parsed file form, so comments never change a hash or count as a local edit. Kind-specific sync behavior is declared on the kind's `sync` spec (`FileSync` in `src/kinds/kind.ts`), and the engine must stay kind-agnostic.

## Goals / Non-Goals

**Goals:**
- A generic header hook any file kind can opt into, with devices as the first user.
- Headers stay current on matching files without touching any other byte.

**Non-Goals:**
- Headers for dir kinds (components): they mirror a remote tree with their own pull.
- Push writing or refreshing headers: push never writes workspace files.
- Preserving a user comment that sits on a `# hactl:` first line.

## Decisions

**Hook shape.** `FileSync` gains `header?(live: PresentLive): string | undefined`, returning the raw text after `# hactl: `. The engine normalizes it to one line (control characters to spaces, whitespace collapsed, trimmed) and treats an empty result as no header, so kinds never handle formatting and a bad HA string can't break the YAML. It lives on `FileSync` only, beside `fileInput`, because `DirSync` has no single file. *Alternative:* returning the full comment line from the kind — rejected, it spreads the marker and escaping rules across kinds.

**Device text in `device.ts`.** Built from the raw registry record: `[manufacturer, model]` joined by a space, then `, <name>` (HA's `name`, never `name_by_user`), then ` (<domains>)` from the sorted unique identifier domains; no header when manufacturer, model and name are all missing. The domain derivation already exists in `toDevices`, so it is shared rather than repeated. `registrySync` stays shared: `device.ts` spreads it and adds `header`.

**The `# hactl:` marker owns the line.** Only a first line starting with `# hactl:` is ever replaced or removed; otherwise the header is inserted above. This makes ownership explicit, so a user's own first-line comment is never lost. *Alternative:* "line 1 belongs to hactl" — rejected, it silently overwrites user comments.

**Full writes prepend; refreshes edit text.** Full writes prepend the header line to the serialized text. The refresh on a matching file is a text edit of the first line rather than a parse-and-reserialize, which would reformat the rest. The edit:
- Skips a leading BOM and keeps it first.
- Uses the file's first line ending (`\r\n` or `\n`) for an inserted line, and keeps the replaced line's ending.
- Places the header before a `---` document marker, where YAML allows comments.
- Writes nothing when the result equals the current text, so a current header keeps the file byte-for-byte unchanged.

Both paths run the text through the existing token scrub.

**Where the refresh runs.** In `pullItem`'s "already matches" branch, only when the kind defines `header`. Files with local edits are skipped before that branch is reached, so they keep their header as is. The pull result needs no new field: matching items are already listed in `pulled`.

## Risks / Trade-offs

- [An integration update rewrites model or name strings across many devices] → a batch of header-only Git diffs with no lock change. Accepted as the cost of fresh headers, and documented in `--help`.
- [A user comment on a `# hactl:` first line is replaced] → the marker makes this explicit, and `--help` states the line belongs to hactl.
- [A hand-created device file has no header until the next pull] → accepted, since push never writes files; documented in `--help`.
