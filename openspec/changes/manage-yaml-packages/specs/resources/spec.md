# Spec Delta

## MODIFIED Requirements

### Requirement: Get lists and items
`hactl get <kind>` SHALL read the active context, without SSH except for components and packages, and print a JSON array of summaries sorted by ID unless the kind says otherwise; `hactl get <kind> <id>` SHALL print one object with the full detail, or fail with `not_found`. Items SHALL refer to related items by ID, and absent fields SHALL be left out, never `null`. Context and connection errors SHALL occur before anything is printed.

#### Scenario: List
- **GIVEN** areas `living` and `kitchen`
- **WHEN** running `hactl get areas`
- **THEN** it prints an array with `kitchen` first, then `living`

#### Scenario: Unknown ID
- **WHEN** running `hactl get entities light.nope`
- **THEN** it fails with `not_found` naming the entity, and standard output is empty
