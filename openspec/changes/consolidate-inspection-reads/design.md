# Design

## Context

Start after `consolidate-reference-semantics` is implemented and verified.
`withHa` supplies a lazy reader, but `sync/status.ts` and `sync/push.ts`
pass the session on without that reader. Other paths create independent
readers. Registry reads list all records for each target. Dashboard reads
repeat recovery and inventory requests. Package listing and loading each
obtain the main configuration before running a guarded command.

## Goals / Non-Goals

Bound redundant inspection work without changing P1 semantics, output order,
diagnostics, selection, permissions or v1 checkpoints. No global/session-wide
response cache, background process, SSH pooling, new dependency or CLI surface.
This is not a claim that independent HA reads form an atomic snapshot.

## Decisions

1. **One reader per inspection, not per connection.** Pass the existing
   inspection reader through status, workspace checking, planning, validation
   and optional impact collection. Keep actual reads lazy and share pending
   results for identical typed requests. Do not cache arbitrary WebSocket
   messages by command name: differently filtered lists can share a name.
   Avoid adding a new cache alongside `haReader`.
2. **Keep selection in kind hooks.** Reuse registry lists and index by stable
   or resource ID where repeated lookup warrants it. Keep entity detail reads
   for fields omitted from lists. Share dashboard metadata, never a body
   between paths. Preserve recovery mode refusal, permission errors and
   deterministic first-failure ordering. Do not widen targeted scans.
3. **End sharing at the plan boundary.** Keep the existing execution path
   uncached for fresh identity/content checks, deferred resolution, verification
   and checkpoints. Review closures retained by deferred steps: merely creating
   a new reader is insufficient if they still close over old inventories.
   Recheck local snapshots after optional scans as before.
4. **Reuse the package guard, not an assumption of stability.** Acquire and
   validate the layout once per deployed scan. Carry its expected digest into
   listing and each guarded read, rechecking remote configuration and paths.
   One layout read, one listing and N bounded loads meet the budget. Prefer
   that over framing multiple files unless a measured alternative also
   preserves aggregate memory limits, individual limits, file identities,
   source locations, guard failures and safe error reporting.

## Measurement

Use deterministic fixtures with valid locks, no drift or deletions, ordinary
reference checks and no impact scan. Populate 25 devices, five areas, two
distinct stored dashboards, four stored automations and one Energy document.
Use simple literal entity and service references, one external statistic and
no optional integrations beyond those needed by the fixture. Count WebSocket
application requests separately from authentication, keepalives, HTTP and SSH.
Require at most nine for status and seventeen each for full preview and
workspace reference checking. Also assert per-query counts so a smaller fixture
cannot conceal repeated reads. Compare with doubled device count.

Measure one- and multi-package scans separately. Report repeated end-to-end
timings and bytes for equivalent inputs before and after, not a network latency
threshold. Preserve P1 behavior using the same fixtures and compare source and
test deltas separately.

## Risks / Trade-offs

Keep one guarded read per file. The single-file fixture takes three SSH calls
and the two-file fixture takes four. Batching the loads alone saves nothing
for one file and one call for two, while the buffered SSH runner would need
aggregate size enforcement, framing and per-file validation. The simpler
approach meets the budget and rejects a layout change between file reads.

- A stale reader can mask a conflict. Test remote edits, newly occupied IDs
  and incorrect read-back between phases, including with force.
- Fewer reads can change error surfaces. Test missing and malformed responses,
  denied access and partial SSH failure without returning successful output.
- Extra plumbing can outweigh savings. Prefer deleting parallel reader paths
  and report any net production growth with its reason.
