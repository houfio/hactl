# history Specification

## Purpose

Lets a person or AI agent inspect recorded entity history, logbook timelines, automation/script execution traces and `context_id` causal chains as compact, redacted JSON, without changing the instance.

## ADDED Requirements

### Requirement: State history
`hactl history <entity-id>` SHALL query HA's `history/history_during_period` WebSocket API for the active context without SSH and print a JSON array of `{ state, changed, attributes }` (with `attributes` included only when `--attributes` is passed, and absent fields omitted), oldest first. Unknown entity ids SHALL fail with `not_found`.

#### Scenario: Recent state changes
- **GIVEN** `light.kitchen` transitioned `off` -> `on` -> `off` within the last 24 hours
- **WHEN** the user runs `hactl history light.kitchen`
- **THEN** it prints those transitions with `state` and `changed`, and omits `attributes`

#### Scenario: Unknown entity
- **WHEN** the user runs `hactl history light.nope`
- **THEN** it fails with `not_found` naming `light.nope` and standard output is empty

### Requirement: Time windows and token bounds
`history` and `logbook` SHALL accept `--since <duration|iso>` (e.g. `30m`, `6h`, `7d` or ISO 8601; default `24h`), `--until <duration|iso>` (default now), and `--limit <n>` (default 100 for `history`, 50 for `logbook`, newest `n` in chronological order). `history` SHALL fetch state-change-only samples by default and accept `--all-samples`. Invalid windows or `--limit < 1` SHALL fail with `usage_error` without connecting.

#### Scenario: Relative window
- **WHEN** the user runs `hactl history sensor.kitchen_temp --since 2h --limit 10`
- **THEN** it queries the last 2 hours and prints at most the 10 most recent transitions

#### Scenario: Invalid duration
- **WHEN** the user runs `hactl history sensor.kitchen_temp --since banana`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Logbook timeline
`hactl logbook` SHALL query HA's `logbook/get_events` WebSocket API and print a JSON array of `{ when, entity, name, state, message, contextId, parentId, userId }` (omitting absent fields), oldest first. It SHALL accept repeatable `--entity <id>` to filter to specific entities, validating each entity exists and failing with `not_found` otherwise.

#### Scenario: Entity logbook with context ids
- **GIVEN** `light.kitchen` was turned on by `automation.evening_lights`
- **WHEN** the user runs `hactl logbook --entity light.kitchen --since 1h`
- **THEN** it prints the entry with `entity: "light.kitchen"`, `state: "on"`, and `contextId`

### Requirement: List automation and script traces
`hactl traces [entity-id]` without `<run-id>` SHALL call `trace/list` and print a JSON array of recent runs (`entity`, `domain`, `itemId`, `runId`, `state`, `scriptExecution`, `trigger`, `error`, `started`, `finished`, `contextId`, `parentId`, omitting absent fields), newest first. It SHALL accept `--domain <automation|script>` (mutually exclusive with `<entity-id>`) and `--limit <n>` (default 20). Non-automation/script ids fail with `usage_error`; unknown ids fail with `not_found`.

#### Scenario: List traces for one automation
- **WHEN** the user runs `hactl traces automation.evening_lights`
- **THEN** it prints recent runs of `automation.evening_lights` newest first

#### Scenario: Domain with entity id
- **WHEN** the user runs `hactl traces automation.evening_lights --domain script`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Inspect one trace run
`hactl traces <entity-id> <run-id>` SHALL query HA's `trace/get` WebSocket API and print the redacted trace object (`entity`, `runId`, `state`, `scriptExecution`, `trigger`, `error`, `started`, `finished`, `contextId`, `parentId`, `steps`, `variables`, `config`). With `--summary`, it SHALL omit `config` and full variable dumps, keeping the trigger, step path, condition outcomes and any error. An unknown `<run-id>` SHALL fail with `not_found`.

#### Scenario: Compact trace summary
- **WHEN** the user runs `hactl traces automation.evening_lights 1700000000.123 --summary`
- **THEN** it prints the run's trigger, step path and error without `config`

### Requirement: Context causal chain
`hactl traces --context <context-id>` SHALL resolve the given `context_id` via `trace/contexts`, `trace/get` and `logbook/get_events` to print `{ contextId, traces, events }`: any matching automation/script trace summaries and the chronological logbook entries carrying that `contextId` or `parentId`. Combining `--context` with `<entity-id>`, `<run-id>` or `--domain` SHALL fail with `usage_error` without opening a connection. If no trace or logbook event matches, it SHALL fail with `not_found`.

#### Scenario: Trace why a light turned on
- **GIVEN** `context_id` `01JABC` belongs to a run of `automation.evening_lights` that turned on `light.kitchen`
- **WHEN** the user runs `hactl traces --context 01JABC`
- **THEN** it prints `{ "contextId": "01JABC", "traces": [...], "events": [...] }` linking the automation run to `light.kitchen`

### Requirement: Self-describing help
`hactl history --help`, `hactl logbook --help` and `hactl traces --help` SHALL document every argument, flag, default window/limit, output shape, that HA retains only a bounded number of stored traces per automation/script, and that every command only reads.

#### Scenario: Help
- **WHEN** the user runs `hactl traces --help`
- **THEN** it names `<entity-id>`, `<run-id>`, `--domain`, `--context`, `--summary`, `--limit`, and the stored-traces retention limit
