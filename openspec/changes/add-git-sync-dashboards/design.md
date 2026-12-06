# Design

## Context

Depends on the editor sync change. Dashboard saving replaces a whole document and does not imply the browser can render it.

## Goals / Non-Goals

Reuse workspace and plan contracts while managing only existing named storage dashboard bodies. Do not create dashboard metadata, clear bodies, use SSH, or touch frontend resources.

## Decisions

- Use dashboard kind and exact `url_path` as identity. Resolve authenticated dashboard metadata and then use `lovelace/config` and `lovelace/config/save` at that path; never fall back to the default. Distinguish a named storage entry with confirmed no body from nonexistent, generated and YAML-mode dashboards.
- Use the common target binding, digest, absence checks, preimage policy, journal and verification. Never surface raw dashboards through review output. Mode and write capability are fail-closed and checked again before saving.
- Limit YAML source size, nesting and alias expansion. Parse a single YAML 1.2 mapping to JSON-compatible values, preserving arrays and unknown card keys. Canonical key ordering affects only comparison, not sequence order. Do not promise comments or layout-preserving export.

## Risks / Trade-offs

HA capabilities and error semantics vary across releases; prove each classification on disposable instances. A client-side recheck still has a race, and persisted custom cards may not render.
