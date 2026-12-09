# Tasks

## 1. Manifest layout

- [x] 1.1 Parse, validate and preserve the optional `layout` object in `hactl-sync.json`. Verify with tests for an unknown kind, a template without `{id}`, an escaping template, and adopt and pull keeping the layout byte-for-byte.

## 2. Adopt path

- [x] 2.1 Add `--path` to `sync adopt` and resolve the export path by `--path`, layout, then default, for every kind including components. Verify with tests for each precedence step, a wrong file type, a path used by another entry, an existing file and a symlinked folder, all writing nothing on refusal. Refuse `--path` with `--overwrite` with `usage_error` before connecting, and test that `--overwrite` keeps the entry's path when a layout would give another.
- [x] 2.2 Document `--path`, the layout object and its precedence in `sync adopt --help` and the `sync` overview help. Verify the help text in the CLI help test.

## 3. Verification

- [x] 3.1 Adopt an automation, a dashboard, a helper and a component into folders on the local test instance, then plan and pull. Run `npm run check` and `openspec validate add-sync-adopt-layout --strict`.

## Workflow follow-up

- Commit the implementation, then archive the change and commit the archive separately.
