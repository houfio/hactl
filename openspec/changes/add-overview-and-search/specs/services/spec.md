# Spec Delta

## ADDED Requirements

### Requirement: Service list bounds and counts
`hactl get services` SHALL accept `--limit <n>` and `--count` under the shared `Bounded lists and counts` rule in `resources` (whole number `>= 1`, truncating the sorted filtered array, printing `{ "count": <n> }` for `--count`, and failing with `usage_error` without connecting if `--limit` and `--count` are combined, if either is combined with `<id>`, or if `--limit` is non-positive).

#### Scenario: Count services in a domain
- **WHEN** the user runs `hactl get services --domain light --count`
- **THEN** it prints `{ "count": <n> }` for the `light` domain
