# Design

## Context

The storage reader joins nine collection APIs with registry and state data. HA also classifies integrations as helpers and exposes entry ownership. A runtime entity name is not a stable configuration key.

## Goals / Non-Goals

Offer one inventory with explicit links to HA identities. Do not add a second listing, new flow support, diagnostics adapters or new reference providers.

## Decisions

- Define search fields once per kind. Match every word across those fields in both commands. Only global search scores and caps results by default. Keep collection ordering, visibility and structured filters; helpers remain collection-only.

- Keep storage IDs and canonical hashes. Join `config_entries/get` with `type_filter: ["helper"]` to registry `config_entry_id`, not to titles. One row per entry including unloaded entries; sort all owned IDs, including disabled ones. This differs intentionally from one UI row per entity.
- For remaining live entities use registry platform or `entity/source` plus `manifest/list` classification. Deduplicate against known ownership first; never classify a missing field alone as proof of YAML origin. Retain known YAML storage IDs. Use `entity:<entity_id>` for otherwise unkeyed helper entities, explicitly a lookup reference, not a configuration ID. Preserve exact case of entry IDs.
- Share reads per invocation. Keep targeted storage reads independent of manifest discovery. Do not add these calls to default search. Distinguish native integration `source` from helper representation in help.
- Reject read-only targets at the kind boundary, including direct attempts to push a file. Never create an entity reference from a discovery-only ID. Keep existing storage document and lock hashes independent of summary changes.

## Risks / Trade-offs

Unregistered entity references change on rename. HA may not expose all package origins. Report only observed identities; do not silently return an incomplete list on a failed required read. Cross-link commands only when shipped.
