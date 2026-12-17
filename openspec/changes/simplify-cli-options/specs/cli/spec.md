# Spec Delta

## ADDED Requirements

### Requirement: Help organized by decision
Built-in help SHALL distinguish modes in usage for `history`, `related` and `watch`. Group options by purpose on `history`, `watch`, `get entity` and `call`. Separate preview and guard options from write overrides on `apply` and `sync push`. Keep meaningful filters, mode restrictions, defaults, output and safety information on the relevant help page.

#### Scenario: Choose the right mode
- **WHEN** inspecting history help
- **THEN** distinguish raw changes, statistic samples and hourly coverage and identify which modes support metrics and limits

#### Scenario: Bound a stream
- **WHEN** inspecting watch help
- **THEN** distinguish event selection from state selectors and identify which stop conditions work for each mode

#### Scenario: Review a write
- **WHEN** inspecting push help
- **THEN** distinguish advisory `--dry-run --references` from `--force` and `--allow-unknown-refs` and explain what each override permits
