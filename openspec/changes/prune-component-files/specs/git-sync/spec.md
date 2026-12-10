# Spec Delta

## ADDED Requirements

### Requirement: Remove omitted component files
When an owned component's desired tree omits files that are still live, and the outcome is local-only, the plan SHALL propose an update that removes them, listing them under `removed`. Apply SHALL back up their bytes in the private preimage before the write, remove them under the live-hash guard after moving new files into place, and verify the final manifest by read-back.

#### Scenario: Module dropped locally
- **GIVEN** an owned component whose live tree matches its baseline
- **WHEN** the user deletes `legacy.py` from the workspace folder, plans and applies
- **THEN** the plan lists `legacy.py` under `removed`, and apply removes it on the instance and verifies the manifest

#### Scenario: File edited in HA
- **GIVEN** an owned component file edited on the instance after the baseline
- **WHEN** the workspace folder omits that file
- **THEN** the plan reports the component divergent and removes nothing

### Requirement: Prune a whole component
A baselined custom component without a manifest entry SHALL follow the pruning rule: when its live tree matches the baseline, the plan SHALL propose deleting `custom_components/<domain>`, and apply SHALL back up every file, remove the folder including runtime caches, verify confirmed absence and mark the operation `restartRequired`.

#### Scenario: Retire a component
- **GIVEN** an owned component that no integration entry uses
- **WHEN** the user removes its manifest entry and folder, plans and applies
- **THEN** the folder is removed on the instance, its absence is verified and the journal marks a restart as required

### Requirement: Component prunes require no integration entry
A component prune SHALL be blocked while HA lists an integration entry for that domain, naming `hactl integration delete <entry-id>`, and apply SHALL recheck immediately before dispatch, failing with `conflict`. Setup through YAML configuration is not detected and SHALL be stated in the help.

#### Scenario: Component still configured
- **GIVEN** an owned component with an integration entry in HA
- **WHEN** the user removes its manifest entry and plans
- **THEN** the plan reports it blocked, naming the entry and `hactl integration delete`

#### Scenario: Entry added after the plan
- **WHEN** an integration entry for the domain appears between plan and apply
- **THEN** apply fails with `conflict` and removes nothing

### Requirement: Recover component removals
An unverified component write SHALL report each written and removed file as verified, unknown or untouched, keep the baseline unless the final manifest verifies, and leave the plan's later operations unattempted.

#### Scenario: Connection lost while removing
- **WHEN** the SSH session ends after some files were removed
- **THEN** apply fails, the journal names the removed files as verified or unknown, and the baseline does not advance

### Requirement: Component deletions in HA are not imported
A component whose manifest entry remains but whose folder HA no longer has SHALL plan as divergent and blocked, and `sync pull --accept-deletion` SHALL stay refused for components. A manifest entry whose folder is missing locally SHALL fail planning like any missing body.

#### Scenario: Folder removed on the instance
- **GIVEN** an owned component whose manifest entry remains
- **WHEN** HA no longer has its folder
- **THEN** the plan reports it divergent and sync neither recreates nor imports the deletion

## REMOVED Requirements

### Requirement: Refuse component deletions
**Reason**: Sync now removes omitted component files and prunes whole components under the general plan and pruning rules.
**Migration**: Remove files from the workspace folder, or the component's manifest entry, and apply the reviewed plan.
