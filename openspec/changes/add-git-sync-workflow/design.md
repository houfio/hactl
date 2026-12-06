# Design

## Context

Guarded config apply (`hactl apply`, `hactl rollback`, `config-workflows` spec) provides canonical JSON hashes, reference validation, backups and read-back for individual configs. Its read-back compares configs in the form HA stores them: HA adds an `id` to saved automations and scenes and renames an automation's `trigger`, `condition` and `action` to plural. It refuses with `conflict` to create an ID that a YAML-defined resource already uses, because HA would accept the write and store a duplicate. Sync is another caller of those operations, not a separate unguarded write path. `hactl snapshot` captures observable runtime inventory; its redacted snapshots cannot represent deployable desired state.

## Goals / Non-Goals

**Goals:** Make Git review useful without requiring hactl to know the Git provider, and make out-of-band HA edits visible before an agent or a person deploys.

**Non-Goals:** Git commands, periodic reconciliation, implicit pruning, automatic merges, runtime-state restore, or generic HA administration. YAML-backed dashboards, blueprint files, helper definitions, registry edits and custom integration deployments are outside this change. A bespoke integration can be reviewed in the same private repo, but its deployment is separate. A future opt-in SSH/filesystem adapter would need its own trust and recovery design.

## Decisions

**Explicit workspace and enrollment.** Use a strict versioned JSON manifest with entries such as `{ kind, id, path }` or `{ kind, id, delete: true }`. Use HA's config ID, not a display name or inferred entity ID. Workspace paths are relative, inside the workspace, and checked before local reads and writes. Process only listed resources; use no repo-provided target definitions, discovery of arbitrary paths, or execution hooks. Resolve the destination locally and present it when enrolling. Key private state by workspace enrollment and resolved context plus normalized URL, recording an instance identity if HA exposes a reliable one. With no independent identity, a host replacement at the same URL cannot reliably be detected; require re-enrollment when the operator replaces the instance. Keep baselines, plans and journals in a `sync/` folder of the hactl state folder, next to guarded apply's `backups/`, never in Git.

**Adopt, plan, apply, pull.** Adopt is the one-time import for an existing resource; a new explicitly managed automation, script or scene can be authored directly and created only after the API confirms absence. An existing resource without a baseline is not an automatic overwrite: adopt it first. Use the same canonical form in all three comparisons: stable object key order, significant array order, explicit absence, and guarded apply's storage normalization, so a workspace body written with singular automation keys or without an `id` does not read as drift against the stored config. Confirmed absence means the editor API reports no config and no live entity of that kind carries the ID; an ID held by a YAML-defined resource is a conflict, never a create. Keep baselines as fingerprints, not secret-bearing config. A missing input file is an error; removing a manifest entry simply stops managing it. Git can review pull changes like any other edit; the command never commits them.

| Baseline to workspace | Baseline to HA | Plan |
| --- | --- | --- |
| Same | Same | No-op |
| Changed | Same | Candidate write, subject to validation and approval |
| Same | Changed | HA-only drift; explicit pull, no write |
| Changed | Changed to the same value as workspace | Converged; no HA write |
| Changed | Changed to a different value | Conflict; neither side overwritten |
| Any | Unknown or unreadable | Unavailable; not equivalent to absent |

On HA-only drift, pull rereads both sides, writes the chosen local body (or an explicitly accepted deletion entry), and advances the baseline only after the local update succeeds. For a divergent conflict, use the plan to review and resolve outside sync: for example, manually reconcile the workspace with HA, accept the converged result, then plan any further Git-only edits. Nothing auto-merges ordered sequences. An approved no-op for a converged result can advance its baseline after rechecking both sides.

**Plan is not permission to run a repo-supplied instruction.** Keep the actionable plan and its identifier in private state; print only a redacted review view. The plan binds the workspace, enrolled destination, manifest/body digest, canonical desired states (including deletion intent), and expected live hashes or absence. Applying it is explicit; reject changed input, drift, unknown kinds or permissions and invalid references before writing. Reference checks reuse guarded apply, with adapter-aware treatment of known literal references, Jinja and dynamic/opaque values; this is not a full HA schema or dependency graph. Recheck each operation just before writing with the shared guard, which compares an expected hash or verifies expected absence. The standalone `apply --if-hash` flag still requires a matching existing config. A local per-target lock coordinates hactl processes, not UI/API users. Do not dispatch the stored plan as an executable payload.

**Recovery without promising a transaction.** Back up the preimage privately before replacing or deleting it, and journal an operation before dialing the write. After a timeout or disconnect, reread to distinguish persisted desired state from an unverified result; do not infer success from a missing response or retry blindly. Stop further writes on unresolved/failing operations and record verified, failed, unknown and unattempted outcomes with backup IDs when present. Only advance verified baselines. Normally recover by inspecting live and the journal, then planning again from a fixed or reverted Git revision. An emergency backup restore is explicit and must not silently override a newer edit.

**API/editor-managed does not mean `.storage`.** HA supports editor REST routes `/api/config/{automation|script|scene}/config/<id>` and can back them with `automations.yaml`, `scripts.yaml` and `scenes.yaml`. Direct edits are observable as HA-only drift *if* those edits change what the selected API returns; a GET may read persisted YAML even before the active automation has reloaded. Conversely, edits to arbitrary includes, packages or a file HA has not reloaded or exposed may not be observable. Fail on read/parse/permission errors, do not equate them with absence, and never use SSH as a fallback. Tell users to choose one owner for an editor backing file rather than mixing raw file sync with editor writes. An API write may schedule asynchronous reload; read-back verifies persistence, not runtime activation, execution or health. Existing action, log, diagnostics, `traces`, `watch` and `snapshot`/`diff` tooling complements this workflow.

**Lovelace has its own adapter.** Use authenticated WebSocket `lovelace/config` and `lovelace/config/save` at the selected `url_path`. Confirm storage mode from dashboard metadata; the presence of a config body alone is not proof of a safe write. Distinguish an autogenerated default, explicitly named empty storage dashboard, YAML-mode, nonexistent and unavailable/permission-refused. V1 manages bodies on existing named storage dashboards, not panel metadata, default generation, frontend resources or body deletion. Treat save as whole-document replacement. Export YAML 1.2 and parse one YAML mapping into a JSON-compatible tree: reject duplicate keys, custom tags including HA `!include`/`!secret`, and non-JSON values; bound parsing and alias expansion. Ignore formatting and comments in semantic diff, preserve sequence order and unknown card keys. Test against supported HA versions; saved configuration does not prove custom cards render.

**Review output is not a lossless export.** Run shared redaction on output and errors. If detection would redact part of a config, make the result review-only and refuse to create a deployable body or advance its export baseline. Reject known redaction placeholders in apply inputs instead of round-tripping them to HA. Do not record raw desired config in a plan or raw source in diagnostics. Private lossless backups follow guarded apply rules, including refusing to persist the active hactl token. Redaction is heuristic; users must still review private data and secrets before committing anything.

## Risks / Trade-offs

- Client-side guards leave a read/write race with the UI or other clients. Keep the window narrow and surface the limit in help; do not claim compare-and-swap.
- HA resource adapters can differ by release, permission and deployment mode. Capability checks must fail closed, and contract tests must cover failure paths as well as payloads.
- YAML authoring for storage dashboards is not raw file management. Users needing comments or HA include semantics as deployment inputs should retain a separate file-based workflow.
- Reference validation cannot prove that an automation is safe to run or that a dashboard renders; don't trigger automations or restart HA as implicit verification.

## Migration Plan

Guarded config apply has landed; reuse it for the initial sync adapters, then add the dashboard adapter behind the same planner. Stale plans, create collisions and divergent conflicts at apply fail with the existing `conflict` code. Existing contexts and settings stay unchanged. Users adopt only the resources they intend to manage; stopping sync does not delete anything from HA.
