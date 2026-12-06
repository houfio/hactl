# Proposal

## Why

Operators need to inspect and deploy explicitly selected custom components without tying file transfer to Git or giving a checkout general SSH access.

## What Changes

- Add standalone SSH pull and guarded push for a single allowlisted `custom_components` domain.
- Add read-only previews, a remote file-hash precondition, verified read-back and private preimages.
- Report that a restart is required after a verified change; never check, reload or restart HA implicitly.
- Do not remove live files, install packages, manage dependencies, or support arbitrary remote paths or commands.

## Capabilities

### New Capabilities

- `custom-component-commands`: Allowlisted, standalone custom-component transfer with verified remote file state.

### Modified Capabilities

- `redaction`: Private component preimages and deployable export boundary.

## Impact

Extends the existing trusted SSH context with a local allowlist; adds a bounded file-transfer adapter for the existing HAOS and Docker context routes.
