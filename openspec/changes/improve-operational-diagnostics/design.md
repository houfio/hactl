# Design

## Context

The trace reader sorts recorded steps but its summary keeps only errors and the
last step. Results are opaque and changed variables may contain sensitive data.
Period history already validates metadata and maps HA buckets; `--limit` slices
that output. Shared window parsing currently rejects `yesterday` and treats
offsetless ISO input as client-local.

## Goals / Non-Goals

**Goals:** Keep recorded facts distinguishable from unavailable evidence. Preserve
existing detailed views and share query, identity and error handling.

**Non-Goals:** No replay, live-state reconstruction, natural-language diagnosis,
lifetime sample discovery, resampling, interpolation or freshness thresholds.

## Decisions

### Project only recorded trace evidence

Keep list selection, `last`, explicit run and event-context resolution together.
Extend the stored-trace boundary for optional recorded configuration and result
variants. Normalize once, then project detail or summary. Use recorded step paths
and occurrence order to associate nested tests, choose/if selections, repeats
and parallel branches. Do not collapse steps by path. Sort by recorded instant
with stable ties; ordering parallel timestamps does not prove causality.

Retain the run envelope and compact `steps`. Use `type`, `path`, `time` and,
as recorded, `entity`, `actual`, `expected`, `operator`, `outcome`, `selected`,
`service`, `child`, `error` and `templateErrors`. Preserve false, zero and
branch index zero. Distinguish default branches from numeric selections.
Use the run's own configuration only to label recorded steps and literal
thresholds; never fetch a possibly edited automation. A failed test is not a
runtime exception. Mark missing evidence with `limitations` codes such as
`steps_unavailable` and `unknown_result` plus the path when available.

Prefer a small allowlist of recognized scalar comparisons, trigger descriptors
and action identifiers over copying `result`, `changed_variables` or the full
stored configuration. Never emit service data, template source or arbitrary
variables through the new projection. Unknown optional shapes degrade only the
affected evidence; malformed required trace envelopes remain HA errors.

### Resolve calendar bounds once

Parse both arguments and validate all flags before I/O. Retain existing ISO,
duration and default behaviour. Recognize only lowercase `today` and `yesterday`;
reject equal or reversed symbolic bounds offline. Capture one `now` and use HA's
`get_config.time_zone` only when needed. A mixed comparison depending on the
zone is not knowable offline: validate it immediately after resolution, before
history, logbook or sample reads. Never fall back to the host timezone.

Use the supported Node runtime's calendar-aware Temporal operations to derive
the HA civil date, subtract a calendar day where needed and resolve each start
of day independently. Do not subtract 86,400 seconds or parse locale-formatted
strings. Verify availability in the standalone runtime and TypeScript build.
An explicit offset remains an instant even in mixed windows.

### Count observed intervals, not metric values

Extend `history`, not `get statistic`: freshness depends on a requested window.
Start with hourly Recorder data only. Validate IDs first, request selected
metrics together, keep HA's conversions and preserve errors. Reject `--limit`
instead of letting a truncated response look like gaps. Don't query unbounded
history to answer a bounded question.

For each series return `id`, `start`, `end`, `unit`, `storedUnit`, `first`,
`last`, `latest`, `expected`, `recorded`, `missing`, `gaps`, `excluded` and
`missingMetrics` where applicable. Copy unit fields from metadata, not guessed
conversions. `first` and `last` are observed bucket starts in `[start,end)`;
`latest` contains only selected fields actually present on that last bucket.
Expose selected metrics absent from a recorded bucket as per-field counts,
not missing hours. Fields unsupported by that series are not evidence of
telemetry loss. Never derive `change` from sums.

Use elapsed UTC hour boundaries for Recorder hourly rows, not local clock labels.
Clip the counting interval inward to complete hours ending no later than now.
Compare sorted distinct bucket instants with that interval. Emit contiguous
`{start,end}` gaps, including leading and trailing gaps, by advancing a cursor
rather than allocating one object per expected hour. `recorded + missing =
expected`. Report excluded intervals with reasons `partial`, `open` or `future`;
never imply completeness from zero eligible hours. Normalize identical duplicate
rows once and reject conflicting or malformed intervals rather than guessing.
HA calendar bounds may enclose 23 or 25 elapsed hours; a fractional-offset zone
can also produce partial edges.

## Risks / Trade-offs

- HA result variants differ by release. Base extraction on sanitized examples
  and degrade optional fields to unknown, not fabricated comparisons.
- A missing hour may reflect retention or delayed ingestion. Report absence at
  query time, not a cause. Avoid treating the end of the last bucket as a
  device reading timestamp.
- Long windows can time out. Keep existing deadlines and narrowing hints;
  never return partial summaries as complete data.

## Migration Plan

Consumers of compact traces must inspect step type and outcome instead of
assuming only the final step and errors survive. Full traces remain available.
No persistent format changes; rollback removes the new flags and calendar words.
