# Spec Delta

## ADDED Requirements

### Requirement: List changes by element
Plan review SHALL report differences in list values by element: `inserted` with its local index, `removed` with its live index, `moved` with both, and changes inside an element matched on both sides under its nested local path, plus its live path when the indexes differ. Elements SHALL be matched by equal content first, then by similar shape, never by position alone. Field changes outside lists keep the `live` and `local` sides.

#### Scenario: Step inserted in the middle
- **GIVEN** an owned automation whose local `actions` gains one step at index 1
- **WHEN** the user reviews a plan
- **THEN** the review reports one inserted element at local index 1 and no changes for the later steps

#### Scenario: Step split and renamed
- **GIVEN** a local `variables` step split into two and other steps given new aliases
- **WHEN** the user reviews a plan
- **THEN** the review reports one inserted step and only the alias changes of the other steps

#### Scenario: Steps reordered
- **WHEN** two unchanged steps swap places locally
- **THEN** the review reports them as moved with their live and local indexes

### Requirement: Plan summary
`hactl sync plan --summary` SHALL save the same private plan as `sync plan` and print redacted JSON with the plan ID, context, URL, counts per outcome and per operation, and per entry its kind, ID, outcome, operation, blocked reason and number of field changes, without field values.

#### Scenario: Summarize before applying
- **WHEN** the user runs `hactl sync plan --summary`
- **THEN** it prints counts and one line per entry without field values, and the printed plan ID applies exactly as a full review's would
