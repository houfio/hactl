## ADDED Requirements

### Requirement: Read automations, scripts and scenes
`hactl get automations|scripts|scenes [id]` SHALL list `{ id, entity, name, state, lastTriggered, hash }` summaries sorted by `entity`, omitting absent fields; YAML-defined items have no `hash`. For an editor config ID it SHALL print that summary plus `config`, exactly the body `hactl apply` accepts, or fail with `not_found`. Help SHALL say that `related` and `traces` take the `entity` value.

#### Scenario: Inspect one automation
- **GIVEN** automation `evening_lights` exists with entity `automation.evening_lights`
- **WHEN** the user runs `hactl get automations evening_lights`
- **THEN** it prints its `id`, `entity`, `name`, `state`, `lastTriggered`, `hash` and `config`

#### Scenario: YAML-defined automation in the list
- **GIVEN** automation `automation.hall_motion` is defined in YAML with ID `hall_motion`
- **WHEN** the user runs `hactl get automations`
- **THEN** its summary has `id` and `entity` but no `hash`

### Requirement: Read dashboards
`hactl get dashboards` SHALL list named dashboards as `{ id, title, mode }` sorted by `id` (the URL path). `hactl get dashboards <url-path>` SHALL print `{ id, mode, hash, title, icon, sidebar, requireAdmin, config }`, where everything after `hash` is exactly the file `hactl apply dashboard` accepts, `config` omitted when no body is saved. An unlisted path SHALL fail with `not_found`; in recovery mode body reads SHALL fail with `ha_error`.

#### Scenario: Dashboard without a body
- **GIVEN** storage dashboard `wall-tablet` has no saved body
- **WHEN** the user runs `hactl get dashboards wall-tablet`
- **THEN** it prints its metadata and `hash` without `config`

### Requirement: Read helpers
`hactl get helpers` SHALL list helpers of the domains `hactl apply helper` supports as `{ id, entity, name, hash }` sorted by `id` (`<domain>.<id>`); YAML-defined helpers have no `hash`. `hactl get helpers <domain>.<id>` SHALL print `{ id, entity, hash, config }` for a UI-created helper, `config` being exactly the file `apply` accepts, and fail with `not_found` otherwise.

#### Scenario: One helper
- **WHEN** the user runs `hactl get helpers input_boolean.guest_mode`
- **THEN** it prints its `id`, `entity`, `hash` and `config`

### Requirement: Read custom components
`hactl get components` SHALL list the domains under `custom_components` on the instance, and `hactl get components <domain>` SHALL print `{ id, hash, files }` with `files` the sorted `{ path, sha256 }` manifest, ignoring `__pycache__` folders and `.pyc` files. Both SHALL use the active context's SSH route and fail with `ssh_not_configured` without one; an absent domain SHALL fail with `not_found`.

#### Scenario: Inspect a component
- **GIVEN** `custom_components/my_integration` holds `__init__.py` and `manifest.json`
- **WHEN** the user runs `hactl get components my_integration`
- **THEN** it prints both files with their digests and the manifest `hash`

#### Scenario: No SSH
- **GIVEN** the active context has no `ssh`
- **WHEN** the user runs `hactl get components`
- **THEN** it fails with `ssh_not_configured`
