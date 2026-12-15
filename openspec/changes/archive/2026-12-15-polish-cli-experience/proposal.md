# Proposal

## Why

An operator can preview a change from help but still has to translate a plural get route into a sync kind and work out the filename and overwrite rules. The root page also spends much of its length on an error dictionary before most users have encountered an error.

## What Changes

- Keep setup, effect groups, output, exit codes and recovery navigation in short root help. Put the full stable error dictionary in the existing extended help.
- Add offline `sync pull <kind> --help` using the actual kind and workspace definitions. Clarify how to protect local edits and what a later push would do.
- Review every route for misleading examples, omitted defaults, redundant prose and ID terminology. Fix recovery instructions without changing error codes.
- Keep existing execution syntax and output. Defer new workspace commands, introspection, completion and structured errors to their own product decisions.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `cli`: compact and extended navigation, contextual pull help and safe recovery guidance.

## Impact

Changes offline documentation, invalid help requests and diagnostic guidance. Affects Stricli integrations, command docs, kind metadata and tests. No change to sync execution, lock format or command JSON.
