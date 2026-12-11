## MODIFIED Requirements

### Requirement: Self-describing help
Every command and group `--help` SHALL document its arguments, flags with defaults, output shape, effects, failure modes, prerequisites (admin token, Supervisor, SSH), retention limits, and how its IDs connect to other commands.

#### Scenario: Command help
- **WHEN** the user runs `hactl call --help`
- **THEN** it documents the service argument, every flag, the output shape and that it can change the instance
