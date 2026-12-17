# Spec Delta

## MODIFIED Requirements

### Requirement: Reference source selection
Deployed reverse lookup SHALL inspect stored documents, managed Energy preferences, registry assignments and supported package sources over configured SSH. Report missing SSH as an omission. `--workspace` with `--references` SHALL instead inspect present managed documents, including new and unchanged files and packages, under normal workspace path rules without credentials, network or writes. Reject `--workspace` without `--references` offline.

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

## ADDED Requirements

### Requirement: Projected reference evidence
Impact SHALL report `{targets,references,coverage}` per inspected operation. Targets are distinct `{kind,id}` identities at risk. Each [reverse reference](#requirement-reverse-references) adds `target` identifying the matched identity. Order targets by kind and ID and matches by target then normal location order. Use existing coverage fields with source `projected` over the surviving documents. Never evaluate templates or expose source text.

#### Scenario: One script with two identities
- **WHEN** a script's runtime entity has been renamed but its direct service retains the editor ID
- **THEN** list both identities and attribute entity and service matches separately

#### Scenario: Uncertain runtime identity
- **WHEN** a removal's runtime identities cannot be established, including a package with dynamic declarations
- **THEN** report known targets only and incomplete coverage with an explicit reason, even with zero matches

#### Scenario: Evidence is not proof
- **WHEN** a literal, a static template lookup and a dynamic expression occur together
- **THEN** distinguish both matches, report the unresolved expression in coverage and do not claim runtime breakage or safety
