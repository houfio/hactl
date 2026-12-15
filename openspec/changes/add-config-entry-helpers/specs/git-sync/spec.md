# Config-entry helper tracking

## ADDED Requirements

### Requirement: Track assigned helper identities
Sync SHALL manage existing UI utility meters and derivatives at `helpers/<domain>.<entry_id>.yaml` with the standard v1 `{ hash }` entry. Use complete helper documents. Never accept `.new` for sync, create or delete these entries via push, or infer generated entity IDs from filenames. Preserve storage helper creation and reference ordering.

#### Scenario: Rename an owned entity
- **WHEN** one tariff sensor is renamed without changing the meter options
- **THEN** the helper path and hash stay unchanged and push remains a no-op

#### Scenario: Missing managed file
- **WHEN** a locked meter file disappears but the entry exists
- **THEN** fail push before writes with `config_error` even with force; suggest restore or offline forget, not integration deletion

#### Scenario: Missing live entry
- **WHEN** a locked derivative entry disappears but the file remains
- **THEN** status reports drift and push refuses recreation with `conflict` even with force; an unlocked file targeting an absent ID fails `not_found`

#### Scenario: No inferred providers
- **WHEN** an automation refers to a nonexistent sensor guessed from a meter entry ID
- **THEN** that helper file alone does not satisfy the reference check

#### Scenario: Create placeholder
- **WHEN** a workspace contains `helpers/utility_meter.new.yaml`
- **THEN** reject it before connecting with `config_error` and direct the user to create with standalone apply and pull the assigned ID
