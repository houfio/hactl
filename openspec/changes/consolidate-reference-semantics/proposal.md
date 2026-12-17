# Proposal

## Why

Validation accepts a chart backed by a retained Recorder series, yet statistic lookup misses that consumer when its ID looks like an entity. A display name can also appear to be a template dependency only because the document was read from a file.

## What Changes

- Index entity-shaped statistic card sources under both supported lookup kinds. Preserve validation's either-or semantics and avoid duplicate findings.
- Keep template evidence out of registry metadata and Energy preferences. Share field interpretation across local, deployed and projected forms without broadening any scan.
- Consolidate helper and editor identity lookup. Preserve the distinction between confirmed runtime identities, planned providers and unknown removals.
- Implement this change first. Establish cross-workflow tests before `consolidate-inspection-reads` changes when information is fetched.

## Capabilities

### New Capabilities

### Modified Capabilities

- `discovery`: Consistent reverse evidence across sources, including alternative chart targets and the limits of template and identity evidence.

## Impact

Kind definitions, reference extraction, workspace checks, projected previews, CLI help and tests. Results change for missing chart hits and spurious template hits, not JSON shapes, blocking policies, commands, flags, dependencies or v1 locks.
