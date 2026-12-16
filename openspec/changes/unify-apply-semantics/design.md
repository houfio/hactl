# Design

## Context

`src/kinds/registry.ts` merges live fields in `prepareRegistry` while `registryFileInput` fills missing sync fields before preparation. The same input therefore has different effects. An existing registry test explicitly expects omission to preserve values.

## Goals / Non-Goals

One canonical managed form for file input, preview, verification and offline comparison. No general patch API, lock migration, automatic rewrites, deletion changes or new resource kinds.

## Decisions

- Route `get --config` through the registered file writer's live read, returning only its canonical form. Never reconstruct settings from display names, inherited areas or effective booleans. Only `user` maps to a writable hidden/disabled override. Existing exports that misclassified another reason require review and a fresh pull.

- Build registry desired state from field definitions and input, not live metadata. Validate required names before clearing optional fields. Share default filling inside the kind; keep only sync-specific validation such as rejecting `entityId` in workspace input.
- Separate desired state from transport. Compare desired and live values to send necessary resets even to patch APIs. Preserve non-user disable/hide reasons and other non-writable data. Never project a user reset onto an integration-owned restriction. Fail a requested impossible change instead of masking a verification mismatch.
- Keep identity outside the field default loop. A rename is an explicit standalone action, not a partial metadata patch. Show other resets alongside it. Keep reference and hash guards, including rename warnings.
- Check other file kinds for implicit inheritance at normalization or submission. Keep their documented schemas, defaults and HA-defined nested payloads; do not introduce a universal field schema.

## Risks / Trade-offs

Existing short scripts can silently clear customizations. Publish the breaking change prominently and show exporting a complete file with targeted pull in a clean directory, editing it and reviewing `--dry-run` before any guarded write. Never suggest using `--force` to preserve omitted values.

## Migration Plan

Land independently before the two new kinds. Review automation inputs manually; there is no reliable automatic conversion of a patch without knowing its intended base. Earlier clients still merge and do not restore cleared values. Recovery requires reapplying a saved complete document.
