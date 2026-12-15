# Design

## Context

`defineKind` erases some generic details while binding `getResource`. Simply deleting the binding would lose the relationship between each filter type, item and reader. `editor` and `dashboard` also reach back into the aggregate registry for reference rules. Commands range from simple output adapters to restart polling, history normalization and binary installation.

## Goals / Non-Goals

**Goals:** Keep typed resource relationships, make workflows callable without Stricli or fake stdout, and prevent the same coupling returning.

**Non-Goals:** No new public API, general DI system, parser rewrite, per-command class hierarchy or changes to invocation, resource semantics or persisted data.

## Decisions

1. Compose reads at the route boundary. Use a typed visitor or equivalent generic binding to keep filters paired with their reader until route construction. Keep `defineKind` declarative. Represent filter facts and value validators in kinds; translate them to Stricli flags in adapters. Move service flag assembly there too. Do not copy supported names into a second table or weaken types to `any`.
2. Move shared environment and pure resource contracts out of get and apply orchestration. Pass assembled reference rules into preparation rather than importing the aggregate index from its members. Keep the kind-specific reference extraction and normalization hooks local. Do not move policy into the transport.
3. Commands parse and render. Operations take ordinary values and the smallest practical environment; return structured results, including optional warnings as data. Keep prompts, stdin, process exits, redaction and rendering at the edge. Use existing connection scopes; preserve validation before opening, cleanup on exceptions, restart reconnect deadlines and stream cancellation. Avoid adding a wrapper when an existing helper already provides this boundary.
4. Group workflows by shared invariants, not directory symmetry. Discovery owns ranking, relation expansion and partial overview results. History and logbook share window checks but retain distinct limiting semantics. Keep template type discrimination and check warnings distinct. Context persistence, verification, restart and distribution each retain their own ordering and failure handling.
5. Prefer existing lint restrictions for import direction. Where necessary use a small test over TypeScript imports, distinguishing type edges from runtime cycles. Disallow Stricli or adapter dependencies from lower layers, kind-to-operation dependencies and registry back-edges. Do not prohibit shared neutral contracts or rely on source line counts.

## Risks / Trade-offs

- Registry type erasure can admit invalid filter combinations. Keep negative compile checks and exercise a filtered, enriched and SSH-backed resource.
- Moving output can change ordering, leak tokens or double-close sessions. Compare existing CLI contracts with direct operation tests on success and failure.
- A broad rewrite would obscure regressions. Move one workflow family at a time, removing the original path immediately. Reject extra indirection with no narrower interface or testable decision.

## Migration Plan

Start with the resource graph, then HA workflows, then local workflows. Run focused tests at each boundary and the complete check on the final tree. Compare source and bundle on read-only operations. Rollback is code-only; no state conversion.
