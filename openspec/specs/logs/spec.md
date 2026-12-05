# logs Specification

## Purpose
Lets a person or script read and follow the logs of a Home Assistant instance, to see what happened after a change.

## Requirements

### Requirement: Read the Core log
`hactl logs` without a source SHALL print the most recent lines of the active context's Core log to standard output as plain text, oldest first, and exit. It SHALL NOT use SSH, need Supervisor or change the instance.

#### Scenario: Instance without Supervisor
- **GIVEN** the instance has no Supervisor and the context has no `ssh`
- **WHEN** the user runs `hactl logs`
- **THEN** it prints the recent log lines and exits with code 0

#### Scenario: Empty log
- **WHEN** HA sends an empty initial log event
- **THEN** it prints nothing and exits with code 0

#### Scenario: No initial log event
- **GIVEN** HA accepted the Core log subscription
- **WHEN** no initial log event arrives within 10 seconds of acknowledgement
- **THEN** it fails with `ha_error` and prints nothing to standard output

### Requirement: Other log sources
`hactl logs supervisor` SHALL print the Supervisor's log and `hactl logs <app>` the log of the app with that slug, in the same form. On an instance without Supervisor both SHALL fail with `ha_error`, saying the source needs Supervisor. An unknown slug SHALL fail with `not_found` naming it. For both finite and followed Supervisor or app reads, response headers SHALL have a 10-second deadline; the body has no deadline.

#### Scenario: App log
- **GIVEN** an installed app with slug `example_app`
- **WHEN** the user runs `hactl logs example_app`
- **THEN** it prints that app's recent log lines

#### Scenario: No Supervisor
- **WHEN** the user runs `hactl logs supervisor` against an instance without Supervisor
- **THEN** it fails with `ha_error` saying it needs Supervisor, and standard output is empty

#### Scenario: Unknown app
- **WHEN** the user runs `hactl logs nope` against an instance with Supervisor
- **THEN** it fails with `not_found` naming `nope`

### Requirement: Plain lines
Terminal color codes SHALL be removed from the lines of every source. A line is a line of text: a record spanning several is printed, redacted and counted as that many lines.

#### Scenario: Colored line
- **WHEN** a source delivers a line wrapped in color codes
- **THEN** it is printed without them

#### Scenario: Record of several lines
- **WHEN** the newest record spans three lines and the user runs `hactl logs --lines 2`
- **THEN** it prints the last two of them

### Requirement: Admin token
Reading any log needs the token of an admin user. When HA refuses a log to a token it otherwise accepts, the command SHALL fail with `ha_error`, saying logs need an admin user's token.

#### Scenario: Not an admin
- **GIVEN** the context's token belongs to a user who is not an admin
- **WHEN** the user runs `hactl logs`
- **THEN** it fails with `ha_error` saying an admin token is needed, and standard output is empty

### Requirement: Limit the lines
`--lines <n>` SHALL print at most the last `n` existing lines. The input SHALL consist of ASCII digits and represent a safe integer from 1 through 9,007,199,254,740,991; otherwise it fails with `usage_error`. Without it, the Core log prints all that HA offers and other sources print 100 lines. HA offers a limited tail of the Core log, so a larger `n` prints what there is.

#### Scenario: Last lines
- **WHEN** the user runs `hactl logs --lines 5`
- **THEN** it prints at most 5 lines, the newest last

#### Scenario: More than HA offers
- **GIVEN** HA offers 100 lines
- **WHEN** the user runs `hactl logs --lines 1000`
- **THEN** it prints those 100 lines and exits with code 0

#### Scenario: Not a count
- **WHEN** the user runs `hactl logs --lines 0`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: One integration
`--integration <domain>` SHALL limit the Core log to lines of that integration and the libraries it uses, including lines continuing such a record. An unknown integration SHALL fail with `not_found`. Combined with a source it SHALL fail with `usage_error`.

#### Scenario: Unknown integration
- **WHEN** the user runs `hactl logs --integration nope`
- **THEN** it fails with `not_found` naming `nope`, and standard output is empty

#### Scenario: With a source
- **WHEN** the user runs `hactl logs supervisor --integration demo`
- **THEN** it fails with `usage_error` and opens no connection

### Requirement: Follow
With `--follow`, `hactl logs` SHALL print the existing lines and then each new line as HA delivers it, until interrupted or the connection is lost, with no deadline after startup and no matter how long the log is silent. `--follow` SHALL have no short form. It SHALL work with `--lines`, `--integration` and every source.

#### Scenario: New line
- **GIVEN** `hactl logs --follow` is running
- **WHEN** HA logs a warning
- **THEN** it is printed without restarting the command

#### Scenario: Quiet log
- **GIVEN** `hactl logs example_app --follow` is running
- **WHEN** nothing is logged for 10 minutes
- **THEN** the command is still running

#### Scenario: Closed pipe
- **WHEN** the reader of standard output closes it
- **THEN** the command ends with code 0 and prints no error

#### Scenario: User interrupt
- **GIVEN** `hactl logs --follow` is following a log
- **WHEN** the user presses Ctrl+C
- **THEN** the command ends with code 0 and prints no error

### Requirement: Lost while following
When the connection ends other than by the user interrupting, `--follow` SHALL fail with `unreachable`, also when HA closed it normally, following the [shared CLI error contract](../cli-errors/spec.md). It SHALL NOT reconnect. While following the Core log, a connection that stops answering SHALL be detected within 60 seconds.

#### Scenario: Restart
- **GIVEN** `hactl logs --follow` is running
- **WHEN** HA restarts and closes the connection normally
- **THEN** it fails with `unreachable`, after the lines already printed

#### Scenario: Silent network loss
- **WHEN** the network drops without closing the connection while following the Core log
- **THEN** it fails with `unreachable` within 60 seconds

### Requirement: Self-describing help
`hactl logs --help` SHALL describe the sources, every flag, the output, that HA's logger settings decide which levels are logged, the limit on existing Core lines, that existing Core lines go back only to HA's last start, the need for an admin token, the need for Supervisor, that `--follow` never ends by itself, and that redaction cannot catch every secret in free text.

#### Scenario: Help
- **WHEN** the user runs `hactl logs --help`
- **THEN** it names `supervisor`, an app slug, `--follow`, `--lines` and `--integration`, and the redaction limit
