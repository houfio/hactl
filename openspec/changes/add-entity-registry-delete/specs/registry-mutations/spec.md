# Spec Delta

## ADDED Requirements

### Requirement: Delete orphaned entity entries
`hactl registry entity delete <entity_id>` SHALL delete only an orphaned registered entity, following the registry preview, guard and verification rules. An entity is orphaned when its live state is restored, or when it has no live state and either its config entry is absent or not loaded, or it has no config entry and is not disabled. Any other entity SHALL fail with `conflict` without writing, because HA could register it again.

#### Scenario: Leftover entry after a migration
- **GIVEN** `automation.old_lights` is registered and its state is restored and unavailable
- **WHEN** the user previews and then deletes it with the preview's hash
- **THEN** the entry is removed, its absence is verified and the entity ID is free

#### Scenario: Entity still provided
- **WHEN** the user previews deleting an entity with a live, non-restored state
- **THEN** it fails with `conflict` explaining that HA would register it again, and gives no hash

#### Scenario: Disabled entity of a loaded integration
- **GIVEN** a disabled entity without a state whose config entry is loaded
- **WHEN** the user previews deleting it
- **THEN** it fails with `conflict` and gives no hash

#### Scenario: Disabled entity without a config entry
- **GIVEN** a disabled entity without a state or a config entry
- **WHEN** the user previews deleting it
- **THEN** it fails with `conflict` suggesting to enable it first, and gives no hash

### Requirement: Entity delete previews references
The entity delete preview SHALL list as `affected` the items HA's related search reports for the entity ID. Its help SHALL state that they are not changed and that dashboards are not checked.

#### Scenario: Remaining references
- **GIVEN** a script still calls the orphaned entity
- **WHEN** the user previews the delete
- **THEN** the preview names the script and the delete leaves it unchanged
