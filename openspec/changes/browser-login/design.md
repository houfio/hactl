# Design

## Context

The CLI currently stores one raw token per context name. Active resolution returns a bearer token before several commands finish local preflight. Profile listing checks keychain availability without contacting HA. The change spans all three paths, not just the login command.

## Goals / Non-Goals

**Goals:** Support interactive and unattended use with one login interface. Keep HA in charge of authentication and retain existing API, SSH and command safety guarantees.

**Non-goals:** No identity provider, hosted callback, device flow, client secret, permissions framework, daemon, profile migration or automatic retry of failed operations.

## Decisions

### Use a public OAuth client

Use `oauth4webapi` rather than implementing OAuth or adding OpenID Connect discovery. Supply HA endpoints derived from the normalized saved base, including path prefixes. Use the library's public-client authentication, state validation, PKCE, grant, refresh and revocation APIs. Keep normal HTTPS and certificate validation. Enable HTTP only for explicitly configured HTTP origins; explain cleartext risk in help. Apply existing network deadlines separately from the five-minute browser wait.

Bind `127.0.0.1` on an assigned port before launching the system browser. Use that origin for `/hactl` (client ID) and `/callback` (redirect URI). Persist the exact client ID for refresh, not the listener. Use the existing child-process environment filtering, no shell, no desktop automation package. Validate authority, method, path, state and unambiguous parameters. Ignore unrelated requests, terminate on a matching denial, respond with a static no-store page and close on every exit. Never log callback URLs or raw provider errors.

### Verify before committing

Both login paths resolve the named profile directly. Validate settings and keychain support first. `--token` is a switch, not an option taking a secret. Reuse the hidden input reader. Check `/api/config` and WebSocket authentication with the candidate only; do not run installation or SSH checks. Keep `context verify` for full connection diagnostics.

On failure, leave the prior credential intact and attempt to revoke any newly issued grant. After a successful replacement, best-effort revoke the superseded OAuth grant only at its bound URL if still configured. Warn with manual recovery if cleanup fails or the URL changed. Never remotely revoke a manually supplied token. Explicit OAuth logout requires confirmation from HA before clearing local state; deleting a profile remains the offline escape hatch. Explain the difference in help.

### One credential per profile

Keep the existing keychain service and account, including raw manual tokens. Use a distinct versioned, base64url-safe envelope for OAuth to fit the macOS stdin protocol. Encoding is not encryption; only the keychain persists the record. Reject malformed tagged values instead of treating them as bearer tokens. Do not accept the reserved envelope format from `--token`.

Model manual and OAuth credentials as a discriminated union. Only OAuth carries the normalized base URL, original client ID, refresh token, access token and absolute expiration computed from `expires_in`. Never forward a stored grant to a changed destination. Require re-login or restoring the old URL for revocation. No automatic reselection or on-disk profile edits. Return `auth` from effective credential metadata, not a validity probe. If keychain access fails, report unknown status; do not trigger browser login.

### Serialize updates, not browser interaction

Use one cross-process guard per keychain account shared by refresh, enrollment, logout and deletion. Scope it to the OS user and account, not a workspace or project. Keep secrets out of guard files. Re-read under the guard, including profile URL and credential identity. For interactive login snapshot before opening the browser and reject superseded results with `conflict` rather than overwriting newer state. Bound waits and document stale-guard recovery.

Separate local credential resolution from obtaining a usable bearer token. Finish applicable offline checks (including SSH prerequisites and access-mode checks) before refresh. Recheck expiry after acquiring the guard, reuse another process's renewal and persist fresh tokens together. Avoid holding a guard during a browser wait or a long-lived stream. On an authentication error never replay an HA operation. Treat an expired grant as `unauthorized`, not an admin refusal or a reason to reopen the browser.

## Risks / Trade-offs

- A keychain update and HA revocation cannot be atomic. Distinguish local save failure, failed cleanup and remote success followed by local failure in recovery hints.
- OAuth increases the number of sensitive values. Extend single-token output and export redaction to loaded secrets; never forward raw library exceptions. Preserve normal output for unrelated data.
- Older HA releases or remote terminals may not support this flow. Offer `login --token` or headless environment credentials, not a silent downgrade from PKCE.
- The pending read-only change also modifies context entries and command effects. Merge those requirements against the then-current specs before archive; preserve both `mode` and `auth` and keep authentication separate from resource writes.

## Migration Plan

Replace `context token-set <name>` in scripts with `context login <name> --token`. The instance must now be reachable for manual login. Existing raw keychain tokens need no conversion. Before downgrading, log out OAuth profiles with the new binary; older versions do not understand OAuth records.
