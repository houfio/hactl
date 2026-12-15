# Tasks

## 1. Resource composition

- [ ] 1.1 Trace imports and baseline representative get, call, apply and sync tests; add missing negative type tests for incompatible filter and reader pairs.
- [ ] 1.2 Remove the dependency of apply and sync on get's environment. Narrow shared contracts to the actual transport, read, input and write needs.
- [ ] 1.3 Move get binding and framework flag assembly out of kind declarations while retaining typed filters, ID checks, summary fields and enrichment after limiting.
- [ ] 1.4 Remove registry back-edges by supplying reference rules to editor and dashboard preparation. Exercise literal, templated and same-push references.

## 2. Workflow boundaries

- [ ] 2.1 Extract overview, search and related decisions; directly test partial reads, ranking, ties, limits and ID checks without process mocks.
- [ ] 2.2 Separate history and logbook queries and mapping from output. Verify pre-connect window errors, ordering, per-entity versus global limits and cause fields.
- [ ] 2.3 Isolate template, check and restart exchanges. Test string versus JSON output, warnings, lost connections, reconnect deadline and cleanup.
- [ ] 2.4 Review context routes and extract multi-step profile, token and verification workflows. Test selection precedence, failure ordering, redaction and no prompt for noninteractive reads.
- [ ] 2.5 Separate upgrade orchestration from its adapter. Keep digest and version checks, atomic replacement and cleanup covered with temporary fixtures only.
- [ ] 2.6 Audit existing get, apply, sync, call, traces, watch and logs boundaries; remove redundant pass-throughs and verify no workflow needs terminal objects for ordinary results.

## 3. Enforcement and verification

- [ ] 3.1 Add automated direction checks for framework, adapter, operation and registry edges; demonstrate detection with an invalid import fixture and acceptance of neutral types.
- [ ] 3.2 Run `npm run check` and compare source/bundle success and failure contracts including stdin, streaming, dry-run and version 1 lock checkpoints.
- [ ] 3.3 Verify representative discovery and ID reads on a read-only HA context. Compare read and preview results against a disposable instance, checking no state changes.
