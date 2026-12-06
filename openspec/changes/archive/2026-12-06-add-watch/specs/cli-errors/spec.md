# Spec Delta

## ADDED Requirements

### Requirement: Streaming NDJSON output exception
`hactl watch` streams one JSON object per line (NDJSON) rather than a single JSON document. If HA drops the connection (`unreachable`) or `--until` is unmet when `--timeout` expires (`timeout`) after lines have already been written, previously emitted lines SHALL remain on standard output while the error is written to standard error.

#### Scenario: Root help describes streaming output
- **WHEN** the user runs `hactl --help`
- **THEN** the output and error guidance identifies `watch` as an NDJSON stream and explains that already emitted lines can remain on stdout on failure

#### Scenario: Drop after output
- **GIVEN** `hactl watch` has already printed one event line
- **WHEN** HA drops the WebSocket connection
- **THEN** the printed line stays on standard output and `hactl watch` fails with `unreachable` on standard error
