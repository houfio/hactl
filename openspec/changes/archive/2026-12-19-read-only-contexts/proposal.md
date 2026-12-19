# Proposal

## Why

People and agents investigating Home Assistant can accidentally change it by omitting `--dry-run` or selecting the wrong context. A saved access mode lets users keep inspection and previews available without relying on every invocation to be careful.

## What Changes

- **BREAKING** Require `mode` on every stored context and `--mode read-only` or `--mode read-write` on creation. Existing files need a manual choice for every context; no default or migration.
- Preserve the mode on unrelated updates and include it in every context entry.
- Refuse operations that can change the selected instance in `read-only` mode, including SSH writes and stateful configuration flows. Allow reads, local changes and supported dry runs.
- Report `read_only` with the context name. No force flag or environment override grants write access.
- Explain the limits in built-in help: this prevents accidental changes through hactl, not direct use of credentials or editing the profile.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `connections`: Require, expose and enforce the selected context's mode.
- `cli`: Complete the command effect classification and document the refusal code.

## Impact

Changes profile validation, command dispatch, error reporting, help, setup examples and fixtures. No changes to Home Assistant permissions, dependencies, project selection files or the sync lock format.
