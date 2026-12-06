# Design

## Decisions

- Use the stable config-entry ID already returned by `get integrations`. Use tested HA lifecycle APIs, and distinguish a request's acceptance from an observed loaded or removed state. Do not retry a request whose outcome is unknown.
- Build the delete preview from entry metadata and available related entity/device IDs, explicit setting-reference data and HA removal constraints. Use a deterministic approval digest of the reviewed target, entry state (including revision when HA exposes one) and impact. Compare immediately before deletion; do not silently assume an unreadable inventory is empty.
- Extend `relatedOf` and search with a shared resolver for authoritative HA Core integration-setting references. Verify supported HA version/permission behavior with fixtures and a disposable instance. Do not infer setting references from config-entry ownership, scrape private storage or scan raw options. Keep identifiers only; distinguish an unavailable index from a successful empty result.
- Keep delete irreversibility apparent; do not imply that deleting leaves all related resources untouched or can be reversed with `rollback`.

## Risks / Trade-offs

HA may perform unload asynchronously, and its relationship data is not a complete inventory of external dependencies.
