## MODIFIED Requirements

### Requirement: Inspect original source
`get package` SHALL list IDs; `get package <id>` SHALL return `{ id, path, size, hash }` with config-relative path and byte count. `--source` requires exactly one ID without filters or list options and SHALL export UTF-8 source without reformatting or appending a newline. Reject incompatible flags with `usage_error`. Fail closed rather than export modified content if token redaction would change the source.

#### Scenario: Exact round trip
- **WHEN** piping `get package heating --source` to `apply package heating --file - --dry-run` without intervening edits
- **THEN** report `noop` even for comments, CRLF and a missing final newline
