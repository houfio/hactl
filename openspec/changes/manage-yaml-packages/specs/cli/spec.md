# Spec Delta

## MODIFIED Requirements

### Requirement: Output formats
Command results SHALL be JSON on standard output except `get packages <id> --source` (original YAML text), `logs` (plain lines), `watch` (one JSON object per line, NDJSON) and `template` (a string result as text, other results as JSON). `--help` and `--version` SHALL print text. Root help SHALL identify the `watch` stream as NDJSON and note that emitted lines can remain on standard output on failure.

#### Scenario: JSON result
- **WHEN** a read command with JSON output succeeds
- **THEN** it prints one JSON document on standard output

### Requirement: Editable JSON export
Every kind taking a JSON-compatible `apply --file` document SHALL support `get <plural> <id> --config`. Print only the editable JSON document using the same file form as pull. Do not create files or acquire ownership. Reject missing IDs, filters, list flags, diagnostics and unsupported kinds with `usage_error` before connecting. Fail with `not_found` for missing items or `conflict` for read-only items, without emitting a partial document.

#### Scenario: Edit without a workspace
- **WHEN** an unchanged editable JSON document is exported and piped to its matching `apply --file - --dry-run`
- **THEN** the operation is `noop` without creating a lock or writing to HA
