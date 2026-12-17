## MODIFIED Requirements

### Requirement: Contextual pull help
`hactl sync pull <kind> --help` SHALL work offline without an ID for every syncable kind. The page SHALL show a targeted invocation, ID source, prerequisites, workspace path, representation, lock effects, conflict handling, result fields and the consequences of pushing the exported item. General pull help SHALL advertise these pages and list supported kinds.

#### Scenario: Export entity metadata
- **WHEN** running `hactl sync pull entity --help`
- **THEN** the page identifies the entity ID, registry requirement, YAML path, rename tracking and the full-record semantics of push, including omitted fields and the ban on creating or deleting entities

#### Scenario: Mirror a component
- **WHEN** running `hactl sync pull component --help`
- **THEN** the page explains SSH, domain lookup and the mirrored directory, not a YAML file, and warns about omitted files

#### Scenario: Unsupported pull kind
- **WHEN** running `hactl sync pull integration --help` or requests an unknown kind
- **THEN** stdout is empty, stderr names the rejected kind with `usage_error` and directs the user to `hactl sync pull --help`, and the shell exit status is 252
