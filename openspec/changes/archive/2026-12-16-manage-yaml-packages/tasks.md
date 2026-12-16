# Tasks

## 1. Standalone package operations

- [x] 1.1 Add the package kind and SSH layout checks. Test HA OS and container path resolution, unsupported includes, collisions, symlinks and reserved names.
- [x] 1.2 Support typed exact-source input and export, guarded staging, deletion and verification. Exercise stdin, tags, CRLF, metadata-only previews, drift, interrupted transfers and output redaction.

## 2. Workspace and validation

- [x] 2.1 Preserve source through v1 pull, status, push and forget. Test comments, conflicts, batch preflight, ordering, repeat no-op, restart reporting and unchanged ordinary YAML behavior.
- [x] 2.2 Implement `check --strict` and document supported layouts, source ownership, validation limits, recovery and separate activation across help and README.
- [x] 2.3 Add explicit init packages with preview, verified backup, guarded insertion, layout checks, idempotence, tests and help.
- [x] 2.4 Run `npm run check` and strict OpenSpec validation. On disposable HA with SSH, compare source and bundle; initialize, deploy, pull, edit, push, check, restart separately and verify runtime effects. Test warning, restoration and removal.
