# Spec Delta

## MODIFIED Requirements

### Requirement: Reference source selection
`related --references` SHALL inspect deployed stored documents, managed Energy preferences, registry assignments and supported packages over configured SSH. Report missing SSH as an omission. `related --workspace` SHALL use the same [reverse references](#requirement-reverse-references) contract for present managed files under workspace rules without credentials, network or writes. With no flag use native HA relationships. Reject both together offline with `usage_error`.

#### Scenario: Local edits are distinct
- **WHEN** a dashboard uses the target only in its workspace copy
- **THEN** workspace lookup names the file and field while deployed lookup does not include it

#### Scenario: Unavailable package sources
- **WHEN** the deployed package layout is unsupported
- **THEN** identify the coverage limitation; if a configured read instead fails due to access or transport, fail the command without partial results

#### Scenario: Energy and registry parity
- **WHEN** live preferences reference a statistic and live registry records assign an area, floor or label
- **THEN** each corresponding lookup reports the managed paths and identities used by an equivalent export, without inventing local files or line numbers

#### Scenario: Missing source versus failure
- **WHEN** HA explicitly has no Energy preferences
- **THEN** count no Energy document; a confirmed unsupported integration instead limits coverage, while permission, transport or malformed required responses abort without partial output

#### Scenario: Workspace selection
- **WHEN** running `related statistic meter:import --workspace` without an active context
- **THEN** include new and unchanged managed files and packages; adding `--references` instead fails with guidance to use `--workspace` alone
