# Design

## Context

HA exposes `config/<area|floor|label>_registry/<create|update|delete>`, `config/entity_registry/update` and `config/device_registry/update`, all admin-only. Every registry record carries `modified_at`, which changes on each write.

## Decisions

- **Typed fields only.** Area: `name`, `floor`, `icon`, `aliases`, `labels`. Floor: `name`, `level`, `icon`, `aliases`. Label: `name`, `color`, `icon`, `description`. Entity: `name`, `icon`, `area`, `labels`, `aliases`, `hidden`, `disabled`, new entity ID. Device: `name`, `area`, `labels`, `disabled`. Omitted flags preserve values; explicit clear flags send `null` only where HA documents it. No raw JSON passthrough.
- **Reference checks.** HA rejects an unknown area on entities and devices, but stores an unknown `floor_id` on an area and drops unknown label IDs without an error. Validate all three against the live registries before writing and immediately before dispatch.
- **Entity IDs.** Track the entity by its registry `id` across a rename. For a requested new ID, HA rejects collisions and cross-domain IDs; report them in the preview. For `--automatic-id`, ask `config/entity_registry/get_automatic_entity_ids` with the pending name and area as overrides; the answer is the ID to write. If HA lacks the command, report it unavailable and give no approval hash. Renaming does not update references, so say so.
- **Delete impact.** Deleting a floor clears it from its areas; deleting an area clears it from entities and devices; deleting a label removes it from every entity, device and area. The preview lists those records from the registries.
- **Approval.** The hash is SHA-256 over canonical JSON of the target fingerprint, operation, normalized request and the `modified_at` of the target and every listed affected record (or confirmed absence for a create). Recompute immediately before writing; mismatch fails with `conflict`. A no-op writes nothing.
- **Verification and recovery.** Read the target back and compare the requested fields; for delete, confirm absence. Print `{ operation, kind, id, before, after, affected, verified }`. Registry metadata is printable after redaction, so the output is the record of the previous state; no local preimage is kept, and a deleted record cannot be recreated with its ID.

## Risks / Trade-offs

Registry APIs vary by HA version, and HA may reject some devices, such as composite ones; such errors are reported, not simulated. The hash narrows but does not close the race with other clients.
