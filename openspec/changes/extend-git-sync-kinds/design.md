# Design

## Context

Depends on the editor sync workflow and the standalone dashboard and component commands. The workflow orchestrates those adapters rather than adding another way to save a dashboard or transfer files.

## Decisions

- **Dashboards.** Key by exact `url_path`. Delegate list lookup, mode and recovery-mode evidence, body parsing, semantic comparison, reference checks and verified saves to the dashboard adapter. Store complete YAML bodies, never patches. A confirmed missing body on a storage dashboard may get a first save guarded by absence; YAML-mode, unlisted or unreadable dashboards are unavailable. A body that disappears from HA is reported, never pulled as a tombstone.
- **Components.** Key by allowed domain with a relative directory body. Validate paths through both the workspace and the transfer boundaries, and refuse overlapping ownership, including through aliases. Use the adapter's manifest (which excludes runtime caches) for baselines, drift and preconditions; source code has no other normalized form. Bind approval to the captured tree bytes and to the SSH target and resolved config folder recorded at enrollment; recheck the allowlist at dispatch.
- **Shared workflow.** Reuse the common target binding, input digest, private sync preimages, journal and baseline advancement only after verified writes. Standalone rollback does not accept sync preimages. Carry a verified component's restart requirement into the result and journal even when a later operation fails; an unresolved dispatch is unknown, not verified.

## Risks / Trade-offs

Both kinds inherit their adapters' concurrency limits. Read-back proves persistence, not rendering or that HA has loaded new component code.
