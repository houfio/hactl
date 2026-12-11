## ADDED Requirements

### Requirement: Print logs
`hactl logs [<source>]` SHALL print the last lines of the Core log (no source), the Supervisor log (`supervisor`) or an app's log (its slug) as plain text, oldest first, without color codes, counting a record of several lines as that many lines. `--lines <n>` keeps the last `n`; by default all Core lines HA offers and 100 for other sources. Sources other than Core need Supervisor, else `ha_error`; an unknown slug fails with `not_found`.

#### Scenario: Last lines
- **WHEN** the user runs `hactl logs --lines 5`
- **THEN** it prints at most 5 Core log lines, the newest last

#### Scenario: No Supervisor
- **WHEN** the user runs `hactl logs supervisor` against an instance without Supervisor
- **THEN** it fails with `ha_error` saying it needs Supervisor, and standard output is empty

### Requirement: Logs of one integration
`--integration <domain>` SHALL limit the Core log to lines of that integration and the libraries it uses, including lines continuing such a record. An unknown integration SHALL fail with `not_found`, and combining it with a source SHALL fail with `usage_error` before connecting.

#### Scenario: With a source
- **WHEN** the user runs `hactl logs supervisor --integration demo`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Follow logs
With `--follow`, `hactl logs` SHALL print the existing lines and then each new line as HA delivers it, with no deadline however quiet the log is. Ctrl+C or a closed standard output SHALL end it with code 0. Any other end of the connection, also a normal close by HA, SHALL fail with `unreachable` without reconnecting; a Core log connection that stops answering SHALL be detected within 60 seconds.

#### Scenario: New line
- **GIVEN** `hactl logs --follow` is running
- **WHEN** HA logs a warning
- **THEN** it is printed without restarting the command

#### Scenario: Restart
- **GIVEN** `hactl logs --follow` is running
- **WHEN** HA restarts and closes the connection normally
- **THEN** it fails with `unreachable`, after the lines already printed

## REMOVED Requirements

### Requirement: Read the Core log
**Reason**: Merged into "Print logs".
**Migration**: None.

### Requirement: Other log sources
**Reason**: Merged into "Print logs".
**Migration**: None.

### Requirement: Plain lines
**Reason**: Merged into "Print logs"; lines are no longer redacted.
**Migration**: None.

### Requirement: Limit the lines
**Reason**: Merged into "Print logs".
**Migration**: None.

### Requirement: One integration
**Reason**: Restated as "Logs of one integration".
**Migration**: None.

### Requirement: Follow
**Reason**: Merged into "Follow logs".
**Migration**: None.

### Requirement: Lost while following
**Reason**: Merged into "Follow logs".
**Migration**: None.
