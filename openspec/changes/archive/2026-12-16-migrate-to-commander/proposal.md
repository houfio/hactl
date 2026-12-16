## Why

The CLI owns a help renderer and positional routing logic that Commander can provide. The trial demonstrated a smaller command layer with generated resource routes and readable offline help.

## What Changes

- Replace Stricli with Commander and its typed extensions. Generate get, apply and targeted pull commands from kind metadata.
- **BREAKING**: use documented switches, not implicit negations or boolean assignments. Reserve extended help for the root. Parser prose can change; error codes, streams and exit statuses stay stable.
- Reject repeated scalar flags, retaining explicitly repeatable filters.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `cli`: specify switch and duplicate handling at the parser boundary.

## Impact

CLI registration, help, tests, lint boundaries and bundled dependencies change. Operations, credentials, file representations and lock version 1 stay unchanged.
