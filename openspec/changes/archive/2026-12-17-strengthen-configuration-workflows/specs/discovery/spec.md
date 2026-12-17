# Spec Delta

## MODIFIED Requirements

### Requirement: Stored document scan
Configuration search, deployed reverse references and deployed reference validation SHALL cover listed editor-managed automations, scripts and scenes and named storage dashboards with saved bodies. Exclude YAML-only, absent bodies and filesystem sources from this API scan. Never render templates. Only reverse references supplement this scan with package sources. Help SHALL state coverage and prerequisites. Failed reads SHALL fail without partial results.

#### Scenario: Refused dashboard read
- **WHEN** a selected dashboard body cannot be read due to permissions after matching a script
- **THEN** fail without printing the script hit or any body

### Requirement: Reverse references
`related <kind> <id> --references` SHALL return `{references,coverage}`. Accept literal target kinds including service and statistic, even for missing IDs; reject unsupported kinds offline. Return unique `{kind,id,path,evidence}` locations with workspace-relative `file` for local sources, package-relative location for deployed packages and one-based `line` where available. Sort by source kind, ID, path, line and evidence. An empty `references` array SHALL still include coverage.

#### Scenario: Investigate a removed entity
- **WHEN** a stored automation targets a removed entity and a script only mentions its ID in a template comment
- **THEN** return only the automation ID and field path as `literal` evidence, not the comment

## ADDED Requirements

### Requirement: Dependency precision
Workspace lookup SHALL include managed registry assignments. Recognize static `has_value`, `expand`, state filters and literal bracket access. Track dynamic lookups even beside known calls; ignore descriptions and routine calculations. Give precise source lines where reliable and omit uncertain line numbers.

#### Scenario: Mixed dependencies
- **WHEN** an expression combines `now()`, `states('sensor.one')` and `expand(variable)`
- **THEN** find the sensor and mark only the dynamic expansion unresolved

### Requirement: Reference source selection
Deployed reverse lookup SHALL include the stored scan and read supported package sources over SSH when configured. Without SSH, report the package omission. `--workspace` with `--references` SHALL instead inspect present managed document files, including new and unchanged files and packages, under normal workspace path rules without credentials, network or writes. Reject `--workspace` without `--references` offline.

#### Scenario: Local edits are distinct
- **WHEN** a dashboard uses the target only in its workspace copy
- **THEN** workspace lookup names the file and field while deployed lookup does not include it

#### Scenario: Unavailable package sources
- **WHEN** the deployed package layout is unsupported
- **THEN** identify the coverage limitation; if a configured read instead fails due to access or transport, fail the command without partial results

### Requirement: Static template evidence
In supported template expressions, reverse lookup SHALL identify literal entity arguments to `states`, `is_state`, `state_attr` and `is_state_attr`, and direct `states.domain.object` access. Mark evidence `template` with the function or access form. Never execute Jinja, follow includes, resolve secrets or infer constructed IDs. Skip comments, raw blocks, prose and quoted code. Static discoveries supplement, not replace, structured literal references.

#### Scenario: Package expression
- **WHEN** a multiline package sensor uses `{{ states('sensor.source') | float }}` and `{{ is_state("binary_sensor.open", "on") }}`
- **THEN** each lookup identifies its call, package, YAML path and source line without disclosing template text

#### Scenario: Do not guess
- **WHEN** a template calls `states('sensor.' ~ room)` or `states(variable)`
- **THEN** report unresolved coverage, never a guessed reference or a deployment failure based on that expression

### Requirement: Reference coverage
Coverage SHALL include `source` (`workspace` or `deployed`), inspected document count, `complete`, unresolved template count and skipped sources or constructs with reasons and locations where known. Completeness refers only to supported managed documents and static forms. Set it false for missing source coverage, dynamic or unsupported expressions and unresolved tags. Help SHALL explain scope, admin and SSH prerequisites and that no matches do not prove a rename safe.

#### Scenario: Empty partial result
- **WHEN** no reference matches and a package contains an unresolved include
- **THEN** return `references: []` with incomplete coverage identifying the include location, not its contents
