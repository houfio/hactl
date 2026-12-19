# Proposal

## Why

Connecting a desktop currently requires creating and copying a long-lived Home Assistant token. A browser login lets Home Assistant handle passwords and MFA while hactl manages a revocable session.

## What Changes

- Make `hactl context login <name>` the interactive setup path. Open the system browser for an existing profile, then return its entry without changing selection.
- Add `hactl context logout <name>` to revoke that profile's OAuth grant and remove the local credential. For manual tokens, remove only the local copy.
- Store credentials in the OS keychain, reuse access tokens and refresh near expiry. Never open a browser implicitly or replay an operation after authentication failure.
- **BREAKING** Replace `context token-set <name>` with `context login <name> --token`, with no alias. Read a long-lived token from a hidden prompt or stdin, never an argument. Verify both login methods before replacing stored credentials.
- Keep `HACTL_TOKEN` for headless use. Show the effective authentication method separately from token availability.
- Keep profile deletion local. Explain when local credential removal leaves a session in Home Assistant and how to revoke it.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `connections`: Browser authorization, storage, renewal, logout, credential precedence and safe recovery.
- `cli`: Distinguish authentication effects from local profile changes and changes to Home Assistant resources.

## Impact

Add `oauth4webapi` to the runtime bundle. Update context commands, credential resolution, keychain handling, diagnostics, help, tests, development setup and the README quickstart. No hosted callback, browser automation dependency, background service, profile migration or sync lock change. The local prototype stays outside Git.
