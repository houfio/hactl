# Design

## Context

`contexts.json` is validated as a whole. `setContext` rebuilds a profile from flags and existing values. Operations resolve a profile and token before using HTTP, WebSocket or SSH. See proposal.md for why the profile should govern all three.

## Goals / Non-Goals

**Goals:** Make each operation declare its effect on HA and check it against the same resolved profile used for execution.

**Non-Goals:** Changing token privileges, restricting local files, preventing deliberate profile edits, granting per-service access or adding speculative modes.

## Decisions

1. Use a required literal union for `mode`, not an optional boolean. Share its values between validation and CLI choices. Keep the flag optional in argument parsing because updates can omit it; require it in the creation branch. Return the stored value through the shared entry builder.
2. Require an explicit read or write intent at `resolveActiveContext`, with no default. After selecting the profile, reject write intent unless it is `read-write`, before resolving credentials or refreshing tokens. Reuse the resolved object rather than selecting again in a separate CLI preflight. Preserve earlier argument, input and workspace validation failures.
3. Classify by possible effects, not transport. Template rendering can use POST, while fetching a pending flow can advance it. Mark shared write paths (including apply/delete) once, using the same parsed dry-run value as execution. Keep flow discovery separate from stateful requests. Audit implicit resolution in HTTP helpers so a writer cannot enter via a read path.
4. Reject a live push as a whole, even if it might find no changes. The workspace guard protects local concurrency, not HA access. Refuse before remote planning or lock updates and release any acquired guard normally.

## Risks / Trade-offs

- Incorrect read classification could allow writes. Test the public commands with fake transports and assert zero outbound calls for refused operations.
- A data-only service is still blocked. Allowing arbitrary calls based on response metadata would confuse response shape with absence of side effects.
- A different profile can point to the same URL. Explain that mode follows the selected profile, not the server or token.

## Migration Plan

Update setup commands before rollout. Back up `contexts.json`, then manually add `"mode": "read-only"` or `"mode": "read-write"` to every entry and check `hactl context list`. An invalid file cannot be repaired by `context set`. Do not rewrite files automatically. For rollback, restore the prior binary with its matching profile file; it has no read-only protection.
