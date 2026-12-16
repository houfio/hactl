# Energy workspace

## ADDED Requirements

### Requirement: One Energy snapshot
`sync pull energy`, `sync status energy` and `sync forget energy` SHALL target root `energy.yaml` without an ID. Record only `{ hash }` at `items.energy.preferences` in lock version 1. Reject other Energy lock IDs and unsafe paths. Use the same complete document semantics as `apply energy`, with existing preview, ownership and conflict rules. Unmanaged sections remain outside sync.

#### Scenario: Round trip
- **WHEN** pulling Energy then running status and pushing unchanged
- **THEN** the only Energy file is `energy.yaml`, status omits it and no preferences are written

#### Scenario: Remove a managed section
- **WHEN** a populated section is removed from a tracked document
- **THEN** preview shows its removal and push clears it; the resulting hash matches a document containing an explicit empty list

#### Scenario: No implicit reset
- **WHEN** a locked Energy file is missing while live preferences exist
- **THEN** even forced push fails `config_error` before writing and suggests restore or `sync forget energy`; forgetting leaves HA unchanged

#### Scenario: Existing file on upgrade
- **WHEN** an unlocked `energy.yaml` differs from configured preferences
- **THEN** status reports `takeover` and unforced push refuses the batch

## MODIFIED Requirements

### Requirement: Push order and progress
Push SHALL create and update floors, then labels, areas, helpers, scripts, scenes, automations, devices, entities, dashboards, Energy preferences and components, then delete in reverse order. Each operation SHALL be a verified `apply`, and the lock SHALL be rewritten after each verified operation. Push SHALL stop at the first failure, naming the failed item and the number of completed operations; later operations are not attempted.

#### Scenario: Failure halfway
- **GIVEN** a push with three creates whose second is refused by HA
- **WHEN** the user pushes
- **THEN** the first item is created and locked, push fails naming the second, and the third is not attempted

#### Scenario: Registry items around the configs
- **GIVEN** the workspace adds a floor, a label, an area on that floor with that label, a helper and the helper's entity file assigning it to the area
- **WHEN** the user pushes
- **THEN** they are written in the order floor, label, area, helper, entity
