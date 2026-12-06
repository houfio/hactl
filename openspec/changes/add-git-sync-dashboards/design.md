# Design

## Context

Depends on the editor sync change and the standalone dashboard commands. The workflow orchestrates the standalone dashboard adapter rather than introducing another way to save a dashboard.

## Goals / Non-Goals

Reuse workspace and plan contracts while managing only existing named storage dashboard bodies. Do not create dashboard metadata, clear bodies, use SSH, or touch frontend resources.

## Decisions

- Delegate exact-path lookup, body parsing, comparison, reference checks and verified saves to the standalone dashboard adapter.
- Use the common target binding, input digest, private sync preimages and journal. Standalone rollback does not accept sync preimages.
- Store complete YAML bodies, not patches or tombstones. Apply the base redaction rules to review and export.

## Risks / Trade-offs

The workflow inherits the standalone adapter's concurrency and rendering limits.
