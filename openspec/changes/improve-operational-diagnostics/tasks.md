# Tasks

## 1. Recorded trace evidence

- [ ] 1.1 Inspect sanitized HA trace responses and add minimal fixtures for recorded tests, branch choices, action attempts and missing optional data. Verify the reader preserves existing detail and list results.
- [ ] 1.2 Project trigger, comparison, outcome, branch and action fields from recorded evidence. Test failed versus skipped tests, absent data, nested branches, repeated paths, child runs, ties, errors, false and zero.
- [ ] 1.3 Use the projection for all single-run selectors and update traces help. Verify equivalent results by ID, last and event context; assert no live-state reads, raw templates, service payloads or variable dumps in summaries.

## 2. Shared calendar windows

- [ ] 2.1 Separate offline bound parsing from HA-zone resolution. Replace the old `yesterday` rejection fixture, test invalid words, reversed windows, one captured clock and unchanged ISO and duration interpretation.
- [ ] 2.2 Resolve civil day starts with HA configuration for history and logbook. Test different host and HA dates, DST transitions, mixed bounds, unavailable zones and absence of extra configuration reads for ordinary windows.
- [ ] 2.3 Update shared window guidance and examples. Verify built help explains elapsed versus calendar time and both commands query the same instants for the previous HA day.

## 3. Hourly Recorder coverage

- [ ] 3.1 Normalize untruncated hourly samples once per request. Test metadata and unit mapping, distinct ID order, zero and null metrics, duplicate rows, unknown IDs, empty series, failed reads and unaffected ordinary history.
- [ ] 3.2 Derive expected and recorded counts, exclusions and compact missing ranges. Verify 23/25-hour days, fractional-offset edges, consecutive and boundary gaps, all-missing, open and future hours, and recorded buckets without a requested metric.
- [ ] 3.3 Expose `history --period hour --summary` and document output, observation limits and freshness. Verify selected latest metrics come only from the last observed bucket. Reject raw, non-hourly and limited summary requests offline.

## 4. Workflow verification

- [ ] 4.1 Run `npm run check` and `openspec validate improve-operational-diagnostics --strict`; verify calendar support in the standalone runtime and check built command examples.
- [ ] 4.2 Compare a summary with the corresponding recorded run and hourly reports with native bucket timestamps over matching windows using read-only HA access. Use isolated fixtures for unavailable variants; record any unverified live cases without retaining private payloads.
