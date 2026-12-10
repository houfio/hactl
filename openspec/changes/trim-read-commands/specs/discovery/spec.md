## MODIFIED Requirements

### Requirement: Instance overview
`hactl overview` SHALL read the active context without SSH and print compact JSON: `version`, `state`, `counts` (entities with a state, devices, areas, floors, labels, services), sorted `domains` (`domain`, `total`, nonzero `unavailable` and `unknown`), `unhealthyIntegrations` (`id`, `domain`, `title`, `state`, optional `reason`) and `repairs` (non-ignored `total`, `bySeverity` when nonempty). Refused or unsupported sections are omitted and named in `unavailable`. It takes no flags.

#### Scenario: Healthy instance
- **GIVEN** an instance with 3 lights (1 unavailable), 2 areas, all integrations loaded, and no repairs
- **WHEN** the user runs `hactl overview`
- **THEN** it prints `version`, `state`, `counts`, `domains` with `light` having `total: 3` and `unavailable: 1`, `unhealthyIntegrations: []` and `repairs: { "total": 0 }`

#### Scenario: Failed integration
- **GIVEN** a config entry for `mqtt` is in state `setup_error` with reason `Cannot connect`
- **WHEN** the user runs `hactl overview`
- **THEN** `unhealthyIntegrations` includes that entry with `domain: "mqtt"`, `state: "setup_error"`, and `reason: "Cannot connect"`

#### Scenario: Unsupported repairs section
- **GIVEN** the instance returns `unknown_command` for `repairs/list_issues`
- **WHEN** the user runs `hactl overview`
- **THEN** `repairs` is omitted and `unavailable` includes `"repairs"`

#### Scenario: Context without SSH
- **GIVEN** the active context has no `ssh`
- **WHEN** the user runs `hactl overview`
- **THEN** it succeeds without any SSH call

### Requirement: Search filters and bounds
`hactl search` SHALL accept repeatable `--type <entity|device|area|floor|label|service|integration>` to narrow searched resource kinds and `--limit <n>` (default 20) to cap results. It searches entities that have a state and enabled devices. Invalid `--type` values SHALL fail with `usage_error` without opening a connection.

#### Scenario: Type filter and limit
- **WHEN** the user runs `hactl search light --type entity --type service --limit 5`
- **THEN** it prints at most 5 matches whose `type` is `entity` or `service`

#### Scenario: Invalid type
- **WHEN** the user runs `hactl search light --type bogus`
- **THEN** it fails with `usage_error` and opens no connection

## REMOVED Requirements

### Requirement: Overview health lists
**Reason**: `unavailableEntities` and `recentErrors` repeat other reads; the overview keeps per-domain unavailable counts.
**Migration**: Use `hactl get entities --state unavailable` and `hactl logs`.
