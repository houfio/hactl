# Design

## Context

Commander already generates routes from kinds. The planner already distinguishes absent desired state from a submitted document; sync uses the same operation.

## Goals / Non-Goals

Separate user intent without duplicating the write engine or changing what can be removed. No prompt, alias, new bulk operation or change to local deletion.

## Decisions

- Generate `apply` routes from kinds with input and `delete` from `canDelete`. Model removal-only declarations without a fake document preparer. Derive the capability table and examples from the same definitions.
- Route deletion directly to the existing removal plan. Keep kind-specific previews and checks in each declaration. Preserve post-write absence checks and uncertainty handling. Never infer removal from a missing file argument or empty stdin.
- Build recovery hints from the verb and target. Keep `delete integration` keyed by entry ID, not domain. Removing a component directory is a separate operation.

## Risks / Trade-offs

Scripts using the old switch must fail before connecting, even with valid file input. Document the break in the implementation commit footer; current help and README describe only the new syntax. Review the apply spec purpose at archive since it still refers to one command.
