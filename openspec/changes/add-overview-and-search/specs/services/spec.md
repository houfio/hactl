# Spec Delta

## ADDED Requirements

### Requirement: Service list bounds and counts
`hactl get services` SHALL accept `--limit <n>` (whole number >= 1) and `--count` (printing `{ "count": <n> }`). Combining either with a positional `<id>` SHALL fail with `usage_error` without opening a connection.

#### Scenario: Count services in a domain
- **WHEN** the user runs `hactl get services --domain light --count`
- **THEN** it prints `{ "count": <n> }` for the `light` domain
