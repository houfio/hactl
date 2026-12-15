# Design

## Context

The renderer already receives Stricli's route, remaining arguments and extended-help mode. Root documentation currently embeds the entire error table. Sync path construction and pull conflicts already know the selected representation and whether a rename destination is occupied. Reuse those facts rather than parsing help prose or reimplementing workspace policy.

## Goals / Non-Goals

**Goals:** Give a first-time user a short path from profile setup to inspecting, exporting and previewing a resource. Make guidance accurate for scripts and people.

**Non-Goals:** No new parser, hidden execution defaults, TTY-dependent behaviour, sync protocol changes or new machine interface. Apply after the architecture work so resource metadata has one owner.

## Decisions

1. Use the existing extended flag for the dictionary instead of a new errors command. Derive the extended list from the same error meanings as diagnostics. Keep setup, local versus HA effects, output exceptions, version and option escaping discoverable in short help. Preserve all command-specific reference material on its command.
2. Share contextual routing between apply and pull, not their semantics. Resolve only the leading positional kind from the route scan. Leave flag-first requests at generic help rather than guessing which tokens are flag values. Keep `--` literal handling. Distinguish unknown, read-only and writable-but-not-syncable inputs using registry membership.
3. Generate examples from singular kind, plural lookup, example ID and pure workspace path construction. Model representation-specific notes as typed kind metadata where necessary. For example, `hactl sync pull entity -h` leads to `hactl get entities`, an export path and a warning that a later push replaces metadata rather than merging it. A component uses a directory. Do not reuse apply file examples as complete sync records.
4. Audit names and defaults against parser definitions before editing. Keep singular operation kinds and plural collections: a config ID and runtime entity ID are different, not interchangeable aliases. Use one running example per workflow. Move exhaustive lists below the example and distinguish service response, log text, streamed events and template output. Avoid repeating field lists in introductions.
5. Review each recovery path against the actual check. Saving a Git commit preserves a copy but does not restore the lock comparison. Suggest saving edits outside the workspace and retrying, explain the overwrite risk, and never offer force for an occupied destination. Avoid interpolating secrets, raw input or unquoted user strings into runnable examples.

## Risks / Trade-offs

- Reducing text can hide a prerequisite. Keep the all-route offline checks and assert required facts rather than snapshotting line breaks.
- An inert parser accepts some invalid combinations. Add focused semantic checks for misleading examples and protect every write example with isolated fixtures.
- Moving the dictionary changes text output. Advertise extended help from the root and retain the stable stderr and exit contracts.

## Migration Plan

Update offline contracts first, then renderer, contextual pages and diagnostics. Compare packaged and source help before release. No stored state changes. Rollback restores prior help and hints only.
