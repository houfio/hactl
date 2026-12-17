# Spec Delta

## ADDED Requirements

### Requirement: Alternative chart targets
For [dashboard statistic sources](#requirement-literal-reference-evidence) accepting either a live entity or Recorder series, reverse lookup SHALL find the same location once per query by either `entity` or `statistic`, independent of current inventory. Validation still requires only one alternative and reports at most one missing target per location. Help SHALL distinguish possible consumers from confirmed runtime failures.

#### Scenario: Retired source
- **GIVEN** a statistic card and a statistics graph with string and object entries naming a retired entity with retained statistics
- **WHEN** querying either target kind with `--references`
- **THEN** return all three locations for each kind; validation accepts the retained series and offline workspace lookup needs no Recorder connection

#### Scenario: Other fields retain their meaning
- **WHEN** looking up an external `source:id` in a statistic card or an entity in an ordinary entity card
- **THEN** the former matches only statistic queries and the latter only entity queries, even with a same-named series

#### Scenario: Removal does not erase history
- **WHEN** projecting removal of an entity used by a statistic card
- **THEN** attribute the card use to the removed entity once without adding the series to removed targets or claiming the chart stops working

### Requirement: Consistent evidence across representations
Equivalent managed fields SHALL yield the same target identities and evidence types in workspace, deployed and projected discovery where the source is supported. Preserve source-specific locations, omissions and selection rules. Registry metadata and managed Energy preferences SHALL contribute structured assignments only, never template hits or unresolved template counts from display text.

#### Scenario: Inert text alongside real references
- **WHEN** a registry name and Energy consumer name contain literal and dynamic template expressions
- **THEN** ignore both expressions in each representation while retaining actual assignments, price entities and statistics

#### Scenario: Active template fields
- **WHEN** the same literal expression occurs in a supported script template
- **THEN** retain static evidence in all inspected representations, including a local line when known, without making it a write blocker

### Requirement: Confirmed runtime identities
Discovery and projected evidence SHALL use the same unambiguous registry ownership for helpers and editor items. A predicted ID allowed for a selected creation SHALL NOT establish what an existing item owns or suppress an at-risk identity. Preserve [projected evidence](#requirement-projected-reference-evidence) limitations when identity is uncertain.

#### Scenario: Collision with a predicted provider
- **WHEN** a selected creation predicts the renamed runtime ID of a helper being removed
- **THEN** retain references to the confirmed old identity instead of asserting the new helper will assume it

#### Scenario: Incomplete ownership
- **WHEN** no unique registry match identifies the entity of a removed script
- **THEN** retain the known direct service, report incomplete identity coverage and do not guess a runtime entity
