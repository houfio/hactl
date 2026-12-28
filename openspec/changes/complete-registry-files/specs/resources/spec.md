# Spec Delta

## ADDED Requirements

### Requirement: Source of a disabled or hidden state
A disabled entity, in lists and in detail, and a disabled device in detail SHALL have `disabledBy` with HA's source, such as `user`, `integration`, `device` or `config_entry`. A hidden entity in detail SHALL have `hiddenBy`.

#### Scenario: Find entities disabled by default
- **WHEN** running `hactl get entity --all`
- **THEN** an entity that its integration disabled has `disabled: true` and `disabledBy: "integration"`

### Requirement: Complete registry export
For areas, floors, labels, entities and devices, `get <kind> <id> --config` SHALL print the same complete document that a first pull writes, including unset fields. Applying it unchanged SHALL be a `noop`.

#### Scenario: Export an entity its integration disabled
- **WHEN** exporting it with `--config`
- **THEN** the document has `disabled: integration`, and applying it leaves the entity disabled
