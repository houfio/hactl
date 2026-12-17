# Spec Delta

## ADDED Requirements

### Requirement: Selected deployment impact
`sync push [kind] [id] --dry-run --references` SHALL append `impact` to deletion rows using [projected evidence](../discovery/spec.md#requirement-projected-reference-evidence). Start from deployed consumers. Substitute selected creates and updates, omit selected deletions and retain deployed versions of all unselected consumers. Never parse unrelated workspace files for a targeted preview. Findings do not change preflight, selection or write refusal rules.

#### Scenario: Unpushed fix
- **GIVEN** a deployed script uses a helper and a local edit removes that use
- **WHEN** previewing just the helper deletion with `--references`
- **THEN** report the deployed script reference even if the whole workspace passes validation

#### Scenario: Coordinated change
- **WHEN** the plan also updates that script to remove the use or deletes the script
- **THEN** omit its former reference; include any use introduced in another selected document

#### Scenario: Isolated selection
- **WHEN** an unselected file is malformed or an unselected local creation mentions the target
- **THEN** neither file affects the targeted projection; an unselected local deletion still leaves its deployed consumer in scope

### Requirement: Impact preview boundaries
The option SHALL require `--dry-run` offline. Preserve the preview array, conflicts, validation findings, stale-plan checks and read-only guarantees. Share one deployed evidence scan across all deletions; skip it without the option or without deletions. Abort required read failures without partial output. Help SHALL contrast the selected projection with whole-workspace validation and document admin access, SSH and incomplete coverage.

#### Scenario: Several removals
- **WHEN** the preview contains two removals and an unrelated update
- **THEN** read each deployed consumer at most once for the impact scan, attribute matches to the relevant removal rows and leave the update shape unchanged

#### Scenario: Failed scan
- **WHEN** a required deployed read fails after some matches were collected
- **THEN** return the underlying diagnostic, no stdout and no HA, workspace or lock changes
