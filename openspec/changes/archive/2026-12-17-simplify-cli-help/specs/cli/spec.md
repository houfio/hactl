## MODIFIED Requirements

### Requirement: Help
Every command and group `--help` SHALL document its arguments, flags with defaults, output shape, effects, failure modes, prerequisites (admin token, Supervisor, SSH) and how its IDs connect to other commands. Bare navigation groups SHALL print their help and change nothing. Bare `apply` and `delete` require a kind; `sync pull` without a kind remains a workspace operation. There SHALL be no implicit `help` subcommands.

#### Scenario: Command help
- **WHEN** running `hactl call --help`
- **THEN** it documents the service argument, every flag, the output shape and that it can change the instance

#### Scenario: context alone
- **WHEN** running `hactl context`
- **THEN** it prints the `context` help listing every subcommand, and exits with code 0

#### Scenario: Canonical child help
- **WHEN** running `hactl get help entity`
- **THEN** fail offline with an unknown command and point to `hactl get --help` rather than invoking child help

### Requirement: Offline navigation
Valid help SHALL print text to stdout and exit 0 without reading tokens or operation inputs, prompting, connecting or making changes. Root help SHALL show setup and group commands by task and effect, one entry per line without expanding child syntax. Keep lines within 80 columns. Point to `--errors` for the complete error reference. Group help SHALL name children and show how to reach their help.

#### Scenario: Start without configuration
- **WHEN** running `hactl --help` without a context
- **THEN** setup through `context verify` appears in the first 24 lines at 80 columns, and the page distinguishes reads, local changes and instance changes without listing every error
- **AND** the page retains output formats, redaction limits, exit statuses and headless selection

#### Scenario: Navigate without a workspace
- **WHEN** running `hactl sync` outside a workspace
- **THEN** it prints the same help as `hactl sync --help`, including how to inspect pull and push separately, without accessing the keychain or HA

#### Scenario: Diagnose a failure offline
- **WHEN** running `hactl --errors`
- **THEN** print every stable code and `internal_error` with meanings and relevant recovery guidance, without repeating root help

#### Scenario: Discover operations without a manual
- **WHEN** reading `hactl --help`
- **THEN** identify statistics under history, configuration search under search, reverse references under related, deployed reference validation under check and unmanaged discovery under sync status
- **AND** distinguish read-only flow discovery from stateful flows, local sync operations from push and previewable changes from restart

## ADDED Requirements

### Requirement: Long-form options only
All hactl options SHALL use long names without short aliases. Use `--help` at every level and root `--version` for the installed version. Reject `-h`, `-H` and `-v` as switches offline with `usage_error` and exit 252. Do not consume retired switches as missing option values. Preserve `-` for standard input where supported and `--` to end option parsing.

#### Scenario: Short help is retired throughout the tree
- **WHEN** running `hactl -h`, `hactl get -h` or `hactl sync pull entity -h`
- **THEN** leave stdout empty and point to the corresponding `--help` invocation without executing an operation

#### Scenario: Version has one spelling
- **WHEN** running `hactl -v`
- **THEN** fail offline with exit 252 and point to `hactl --version`

#### Scenario: Literal short-looking argument
- **WHEN** running `hactl search -- -h`
- **THEN** treat `-h` as the search text, not a switch

### Requirement: Standalone error reference
`--errors` SHALL be an offline, root-only text lookup with exit 0 and empty stderr. Reject combinations with commands, arguments or other options, and reject obsolete `--help-all` and `-H` as flags before execution. Help and reference switches SHALL NOT silently become missing option values. Preserve literal arguments after `--`.

#### Scenario: Mixed invocation
- **WHEN** running `hactl --errors restart` or `hactl restart --errors`
- **THEN** return `usage_error` with exit 252, empty stdout and no connection or restart

#### Scenario: Old reference switch
- **WHEN** invoking `hactl --help-all` or `hactl -H`
- **THEN** fail offline with exit 252 and direct the user to `hactl --errors`

#### Scenario: Missing value before reference
- **WHEN** invoking `hactl apply automation evening --file --errors`
- **THEN** reject the missing file value without reading files or contacting HA

### Requirement: Navigation before reference
Group help SHALL start its child index within the first 24 lines before long explanations. List each child once in the index, combining resource capabilities with navigation where applicable. Preserve usage, prerequisites, safety notices and preview-first examples. Leaf help SHALL put arguments and options after examples and before detailed reference text. Clearly label output and separate applicable behaviour, safety, recovery and related command guidance.

#### Scenario: Choose a resource
- **WHEN** reading `hactl get --help`
- **THEN** one list describes each kind, whether an ID applies, supported read and write operations and restrictions, without a second command table

#### Scenario: Find write safeguards
- **WHEN** reading `hactl apply automation --help` directly
- **THEN** see the write warning, dry-run example, arguments and options before detailed output
- **AND** learn how to export the complete document, avoid omitted-field resets, guard the write and handle conflicts without needing another page

### Requirement: Copyable examples
Help SHALL keep each example invocation intact on a single line of at most 80 columns including indentation. Use concrete, syntactically valid example values rather than shell-active placeholders. Where input is required, explain how to supply it. Preserve the intended arguments and flags when copied; never execute examples to render help.

#### Scenario: Multiple metrics
- **WHEN** reading an example requesting both minimum and maximum from `history`
- **THEN** both `--metric` options and their values appear on the same invocation line

### Requirement: Contextual usage recovery
Command and option parsing failures SHALL preserve existing exit statuses and direct users to the deepest recognized command's `--help` when no more specific recovery applies. Use only registered command names in help paths, never option values or resource IDs. Preserve more actionable diagnostics.

#### Scenario: Incorrect option
- **WHEN** running `hactl get entity light.kitchen --bogus`
- **THEN** fail offline with exit 252 and point to `hactl get entity --help`

#### Scenario: Unknown command
- **WHEN** running `hactl nonexistent`
- **THEN** fail offline with exit 251 and point to `hactl --help`
