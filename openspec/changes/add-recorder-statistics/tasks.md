# Tasks

## 1. Recorder metadata

- [x] 1.1 Add typed metadata reads for all or selected IDs and classify statistics request deadlines. Test unknown commands, permission errors, malformed responses and timeouts without partial output.
- [x] 1.2 Register the read-only statistic kind and its filters. Test ID ordering, external IDs, circular means, absent names, distinct display and stored units, combined filters, counts, limits and offline misuse. Document metadata and navigation in statistic and Energy help.

## 2. Discovery

- [x] 2.1 Separate explicit search participation from default coverage through typed kind metadata. Share statistic matching with collection filters and update search help. Test mixed rankings, ID reuse, shared limits, refused reads, config rejection and no Recorder requests by default.

## 3. Period history

- [x] 3.1 Add period and repeatable metric parsing with shared window handling. Document valid modes, defaults and restrictions. Test all supported choices, invalid combinations before connecting and unchanged raw history and logbook requests.
- [x] 3.2 Validate distinct IDs through one metadata lookup and query HA buckets with selected metrics. Test mixed external and historical IDs, unknown IDs before sample reads, missing Recorder and slow sample requests.
- [x] 3.3 Project numeric metrics and UTC boundaries with per-series limits. Test omitted series, zero versus null, reset times, DST boundaries, actual HA change values and unit labels. Add history help and README examples for measurements and consumption.

## 4. Integration checks

- [x] 4.1 Run `npm run check` and `openspec validate add-recorder-statistics --strict`. Inspect built help for discovery, history and Energy navigation.
- [x] 4.2 Exercise metadata to period history on available HA installations read-only. Compare hourly measurements and daily external consumption against HA results where available, check missing Recorder diagnostics and report unverified cases.
