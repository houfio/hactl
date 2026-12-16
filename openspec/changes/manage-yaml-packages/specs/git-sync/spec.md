# Spec Delta

## MODIFIED Requirements

### Requirement: Workspace layout
The current directory SHALL be the workspace; sync does not search parents. Items SHALL be `<id>.yaml` files in `packages`, `floors`, `labels`, `areas`, `automations`, `scripts`, `scenes`, `helpers` (`<domain>.<id>`), `devices`, `entities` and `dashboards` (`<url-path>`), or `custom_components/<domain>/` trees, each holding what `hactl apply` accepts for the kind. Other files in those folders, symlinks and invalid IDs SHALL fail with `config_error` before contacting HA.

#### Scenario: Wrong extension
- **WHEN** the workspace holds `automations/evening.json`
- **THEN** sync fails with `config_error` naming the file, without contacting HA

#### Scenario: Unrelated files
- **WHEN** the workspace also holds `README.md` and `.git/`
- **THEN** sync ignores them

#### Scenario: Invalid entity file name
- **WHEN** the workspace holds `entities/kitchen.yaml`, which is not an entity ID in `<domain>.<id>` form
- **THEN** sync fails with `config_error` naming the file, without contacting HA

### Requirement: Lock file
`hactl-lock.json` SHALL hold `version: 1` and `items` mapping apply kind and managed ID to `{ hash }`, plus registry `id` for entities. Use SHA-256 of the last pulled or verified file form (component: sorted manifest; package: exact bytes; otherwise canonical JSON). Any other shape, version or entry field SHALL fail with `config_error`. Rewrite the lock after pulls and verified push operations.

#### Scenario: Stop managing an automation
- **GIVEN** `evening_lights` is in the lock and its file exists
- **WHEN** the user removes it from the lock and deletes its file
- **THEN** `hactl sync push` neither changes nor deletes `evening_lights` in HA

#### Scenario: Old ID-list lock
- **GIVEN** `hactl-lock.json` maps `automation` to an array of IDs
- **WHEN** the user runs any sync command
- **THEN** it fails with `config_error` naming the lock, without contacting HA

#### Scenario: Lock without a version
- **GIVEN** `hactl-lock.json` maps kinds to items directly, without `version` and `items`
- **WHEN** the user runs any sync command
- **THEN** it fails with `config_error` naming the lock, without contacting HA

#### Scenario: Lock from a newer hactl
- **GIVEN** `hactl-lock.json` holds `version: 2`
- **WHEN** the user runs any sync command
- **THEN** it fails with `config_error` naming the unsupported version, without contacting HA

#### Scenario: Start managing an entity's metadata
- **GIVEN** HA has entity `light.kitchen` with aliases set in the UI
- **WHEN** running `hactl sync pull entity light.kitchen`
- **THEN** `entities/light.kitchen.yaml` holds its metadata as `hactl apply entity` accepts it, the lock lists it under `entity` with its hash and internal registry ID, and no other entity is pulled

### Requirement: Pulled YAML is unambiguous
Except for verbatim package source, every YAML file `sync pull` writes SHALL quote each string scalar, value or key, that a YAML 1.1 or YAML 1.2 parser would resolve to anything other than that string, such as a number, boolean, null or date. Parsing the file with either version SHALL give the live item's file form.

#### Scenario: Sexagesimal-looking string
- **GIVEN** a live automation has `offset: "0:00:00"`
- **WHEN** running `hactl sync pull automation <id>`
- **THEN** the file holds `offset: "0:00:00"`, which a YAML 1.1 parser reads as a string

#### Scenario: YAML 1.1 boolean word
- **GIVEN** a live automation compares a state to the string `on`
- **WHEN** the user pulls it
- **THEN** the file holds `"on"` quoted

#### Scenario: YAML 1.2-only number form
- **GIVEN** a live helper holds the string `0o12`
- **WHEN** the user pulls it
- **THEN** the file holds `"0o12"` quoted

#### Scenario: Unambiguous values stay plain
- **GIVEN** a live script holds the string `kitchen`, the number `12` and the boolean `true`
- **WHEN** the user pulls it
- **THEN** they are written as `kitchen`, `12` and `true` without quotes

### Requirement: Push order and progress
Push SHALL create and update floors, then labels, areas, helpers, scripts, scenes, automations, devices, entities, dashboards, Energy preferences, components and packages, then delete in reverse order. Each operation SHALL be a verified write, and the lock SHALL be rewritten after each verified operation. Push SHALL stop at the first failure, naming the failed item and the number of completed operations; later operations are not attempted.

#### Scenario: Failure halfway
- **GIVEN** a push with three creates whose second is refused by HA
- **WHEN** the user pushes
- **THEN** the first item is created and locked, push fails naming the second, and the third is not attempted

#### Scenario: Registry items around the configs
- **GIVEN** the workspace adds a floor, a label, an area on that floor with that label, a helper and the helper's entity file assigning it to the area
- **WHEN** the user pushes
- **THEN** they are written in the order floor, label, area, helper, entity

### Requirement: Push result
On success push SHALL print `{ operations, restartRequired }`: `operations` lists `{ kind, id, operation }` for every write in order, omitting no-ops, and `restartRequired` is `true` when a component or package changed. Push SHALL NOT reload, check the configuration or restart HA.

#### Scenario: Component updated
- **WHEN** a push updates a custom component
- **THEN** the result has `restartRequired: true` and HA is not restarted

### Requirement: Status classification
Each row SHALL contain `{ kind, id, status }`. Compare file forms to v1: exact package bytes, component manifests, otherwise canonical JSON. Report observed state, not permission to perform an operation. Unlocked files SHALL report `local_added` if absent remotely, `untracked_match` if identical, or `takeover` if different. Locked items follow the cases below, with tracked renames taking precedence.

#### Scenario: One side changed
- **WHEN** only one side differs from the base
- **THEN** report `local_modified`, `local_deleted`, `remote_modified` or `remote_deleted` according to side and presence, even for protected records

#### Scenario: Both sides compared
- **WHEN** both sides match the base or both differ from it
- **THEN** report `clean` for two base matches, `converged` for the same edit, `converged_deleted` for two absences and `conflict` for divergent edits or edit versus deletion

#### Scenario: Registry rename
- **WHEN** the stable registry ID resolves to a different entity ID
- **THEN** the old ID reports `remote_renamed` with `newId`, `local` (`unchanged`, `modified` or `missing`) and `occupied` (destination file or lock exists), even if the old ID was reused

#### Scenario: Not a validation pass
- **WHEN** a new file targets an absent device
- **THEN** status reports `local_added` but push still cannot create the device

## ADDED Requirements

### Requirement: Source package sync
`sync pull package <id>` SHALL store original bytes at `packages/<id>.yaml` without a header. Status, push, pull and offline forget SHALL use the same bytes and v1 `{ hash }` base. Validate the whole batch before writing; never predict entities from packages. Missing tracked source means deletion on push subject to normal drift checks. Only checkpoint verified changes.

#### Scenario: Changed remote package
- **WHEN** only remote formatting changed since pull and local source was edited
- **THEN** push reports a conflict and preserves the file and lock without force

#### Scenario: Deployment and repeat
- **WHEN** a new package is pushed and then the unchanged workspace is pushed again
- **THEN** the first push verifies the file and reports restart required; the second has no operations or restart requirement
