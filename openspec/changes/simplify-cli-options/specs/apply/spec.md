# Spec Delta

## ADDED Requirements

### Requirement: Applicable reference override
`apply` SHALL advertise and accept `--allow-unknown-refs` only for kinds subject to [reference checks](#requirement-reference-checks). Reject unsupported use on either side of the kind with `usage_error` before reading input or connecting. Preserve `sync push` override semantics.

#### Scenario: Unsupported override
- **WHEN** supplying the override for floor, label, helper, component or package, even during preview
- **THEN** fail offline with empty stdout and omit the option from that kind's help

#### Scenario: Supported override
- **WHEN** applying a script with a missing literal target using the override
- **THEN** retain the existing exception for missing targets without bypassing failed reads or validation errors
