# Tasks

## 1. Generic header hook

- [ ] 1.1 Add `header?(live: PresentLive): string | undefined` to `FileSync` in `src/kinds/kind.ts` with a one-line doc comment; verify `npm run typecheck` passes
- [ ] 1.2 In `src/commands/sync.ts`, normalize the hook text to one line (control characters to spaces, whitespace collapsed, trimmed, empty means none) and prepend `# hactl: <text>` on both full writes (fresh/forced pull and entity rename move); verify with `tests/git-sync.test.ts` cases using a test kind or device fixture: header present, lock hash equals the header-less form hash, a newline in the text becomes a space, an automation pull has no header line, and a push with a hand-edited header is a noop

## 2. Header refresh on matching files

- [ ] 2.1 In `pullItem`'s matching branch, for kinds with `header`, edit only the first line as the design describes (replace a differing `# hactl:` line, remove it when there is no header, otherwise insert above; keep a BOM first, follow the file's line ending, go before `---`) and write only when the text changes; verify with `tests/git-sync.test.ts` cases: stale header replaced with user comments byte-identical, header inserted above a user first-line comment, current header leaves the file byte-for-byte unchanged, BOM and CRLF files, a `---` file, a locally edited file with a stale header is skipped and unchanged, and an automation starting with `# hactl: notes` stays byte-for-byte unchanged
- [ ] 2.2 Update the `sync pull` help in `src/commands/sync.ts`: the `# hactl:` header for kinds with one (devices), that pull keeps it current by editing only that line, that this line belongs to hactl, and that push never adds it; verify `hactl sync pull --help` shows the text and any help snapshot test passes

## 3. Device header

- [ ] 3.1 Implement `header` in `src/kinds/device.ts` (spread `registrySync('device', 7)`) from the raw registry record: manufacturer and model, `, ` plus HA's `name` (never `name_by_user`), ` (` sorted unique identifier domains `)`, no header when manufacturer, model and name are all missing; share the domain derivation with `toDevices`; verify with tests for the full text, a user-renamed device showing HA's name, a device with only a name, and a device with nothing to describe

## 4. Integration

- [ ] 4.1 Run `npm run check` and verify it passes
- [ ] 4.2 Against a disposable Home Assistant test instance, pull a device into a fresh workspace and check its header, then edit the header by hand and pull again and check that only the first line was restored; then push and check the device is a noop
