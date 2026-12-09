# Spec Delta

## ADDED Requirements

### Requirement: Delete orphaned entity entries
`hactl registry entity delete <entity_id>` SHALL delete only a registered entity whose live state is absent or restored, following the registry preview, guard and verification rules. An entity still provided by a loaded integration SHALL fail with `conflict` without writing. The preview SHALL list the configs and dashboards that still refer to the entity ID and state that they are not changed.

#### Scenario: Leftover entry after a migration
- **GIVEN** `automation.old_lights` is registered and its state is restored and unavailable
- **WHEN** the user previews and then deletes it with the preview's hash
- **THEN** the entry is removed, its absence is verified and the entity ID is free

#### Scenario: Entity still provided
- **WHEN** the user previews deleting an entity with a live, non-restored state
- **THEN** it fails with `conflict` explaining that HA would register it again, and gives no hash

#### Scenario: Remaining references
- **GIVEN** a script still calls the orphaned entity
- **WHEN** the user previews the delete
- **THEN** the preview names the script and the delete leaves it unchanged
