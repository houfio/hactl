# Design

## Decisions

- Resolve exact `url_path` against authenticated dashboard metadata; use `lovelace/config` and `lovelace/config/save` against that same path. Distinguish present, confirmed no body and unavailable without using a write as a probe. Never fall back to the default. Fail closed on writability if a supported HA version does not provide adequate evidence.
- Share the target resolution, body parsing and canonical comparison, reference validation and guarded save with the future Git dashboard adapter. Reuse the live reference inventory in `src/commands/config-refs.ts` for recognized literal references; arbitrary card-specific semantics and templates are not validated.
- Apply a bounded RFC 6902 patch to the reviewed live mapping in memory and validate the result, not just the patch values. The API still gets a complete body. Compute the hash before redaction; diff the semantic bodies, ignoring mapping order but not array order.
- Use standalone backup metadata and storage; reject backups from sync. The first save has no preimage, so it cannot be undone by clearing the body. Detect unknown outcomes through read-back rather than retrying a save.

## Risks / Trade-offs

Client-side freshness checks are not atomic, read-back proves persistence rather than rendering, and HA permissions and error semantics must be exercised on supported disposable instances.
