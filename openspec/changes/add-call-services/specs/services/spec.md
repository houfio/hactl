# Spec Delta

## Purpose

Lets a person or script call Home Assistant services, and discover which services exist and which fields they take.

## ADDED Requirements

### Requirement: Call a service
`hactl call <domain>.<service>` SHALL call that service on the active context and print the states it changed as a JSON array of `{ id, state }`, sorted by `id`. A service that changes nothing SHALL print `[]`. It SHALL NOT use SSH or ask for confirmation.

#### Scenario: Turn on a light
- **GIVEN** `light.kitchen` is off
- **WHEN** the user runs `hactl call light.turn_on --entity light.kitchen`
- **THEN** it prints `[{ "id": "light.kitchen", "state": "on" }]`

#### Scenario: Nothing changed
- **GIVEN** `light.kitchen` is already on
- **WHEN** the user runs `hactl call light.turn_on --entity light.kitchen`
- **THEN** it prints `[]`

#### Scenario: Missing token
- **GIVEN** the active context has no token
- **WHEN** the user runs `hactl call light.turn_on`
- **THEN** it fails with `token_missing` and makes no request

### Requirement: Service id
The service SHALL be given as `<domain>.<service>`. Anything else fails with `usage_error`. A service that does not exist fails with `not_found` naming it.

#### Scenario: Malformed id
- **WHEN** the user runs `hactl call turn_on`
- **THEN** it fails with `usage_error` and makes no request

#### Scenario: Unknown service
- **WHEN** the user runs `hactl call light.nope`
- **THEN** it fails with `not_found` naming `light.nope`, and standard output is empty

### Requirement: Targets and data
`--entity`, `--area` and `--device` SHALL be repeatable and take ids as printed by `hactl get`; they become the call's `entity_id`, `area_id` and `device_id`. `--data` SHALL be a JSON object holding the service's other fields. A target flag SHALL replace the same key in `--data`. `--data` that is not a JSON object fails with `usage_error`. Targets are not checked for existence.

#### Scenario: Targets and data
- **WHEN** the user runs `hactl call light.turn_on --area kitchen --area hall --data '{"brightness": 128}'`
- **THEN** HA receives `area_id` `["kitchen", "hall"]` and `brightness` `128`

#### Scenario: Data is not an object
- **WHEN** the user runs `hactl call light.turn_on --data '[1]'`
- **THEN** it fails with `usage_error` and makes no request

#### Scenario: Flag wins over data
- **WHEN** the user runs `hactl call light.turn_on --entity light.a --data '{"entity_id": "light.b"}'`
- **THEN** HA receives `entity_id` `["light.a"]`

### Requirement: Rejected calls
When HA rejects a call, the command SHALL fail with `ha_error` carrying HA's message. A service that must return a response is not supported and fails the same way.

#### Scenario: Invalid field
- **WHEN** HA answers a call with HTTP 400 and message `extra keys not allowed @ data['bogus']`
- **THEN** it fails with `ha_error` containing that message, and standard output is empty

### Requirement: List services
`hactl get services` SHALL print a JSON array of `{ id, name, description }` for every service, `id` being `<domain>.<service>`, sorted by `id`. `--domain` SHALL keep only that domain. Absent fields SHALL be left out, never `null`.

#### Scenario: One domain
- **WHEN** the user runs `hactl get services --domain light`
- **THEN** it prints only `light.*` services, such as `light.turn_on`

#### Scenario: Context without SSH
- **GIVEN** the active context has no `ssh`
- **WHEN** the user runs `hactl get services`
- **THEN** it succeeds without any SSH call

### Requirement: One service in full
`hactl get services <id>` SHALL print one object that adds `target: true` when the service accepts targets, and `fields`: an array of `{ id, name, description, required, example, selector }`, sorted by `id`, with absent fields left out. An unknown id fails with `not_found`.

#### Scenario: Fields of a service
- **GIVEN** `light.turn_on` has a required field `brightness`
- **WHEN** the user runs `hactl get services light.turn_on`
- **THEN** it prints `light.turn_on` with `target: true` and a `fields` entry whose `id` is `brightness`

#### Scenario: Unknown service
- **WHEN** the user runs `hactl get services light.nope`
- **THEN** it fails with `not_found` naming `light.nope`
