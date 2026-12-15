# Energy help

## ADDED Requirements

### Requirement: Energy editing guidance
Offline Energy help SHALL use ID-free examples, distinguish built-in preferences from dashboards, identify the managed lists, explain statistic IDs and admin requirements, and reserve `energy.yaml`. Warn that apply and push clear omitted managed lists and that `{}` clears all four. Show how to export first, preview removals and check the target.

#### Scenario: Add one consumer
- **WHEN** reading `apply energy --help`
- **THEN** the user can preserve sources and consumers by editing the full `config` from `get energy` and previewing the guarded write before execution

#### Scenario: Stop managing Energy
- **WHEN** reading `sync pull energy --help`
- **THEN** it explains the fixed path, previews and `sync forget energy` without suggesting an ID or dashboard reset
