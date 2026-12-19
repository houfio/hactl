# Tasks

## 1. Credential storage

- [ ] 1.1 Model manual and OAuth credentials in the keychain. Test raw tokens, tagged record round trips on both backends, invalid records, URL binding and secret-free process arguments.
- [ ] 1.2 Expose effective `auth` in entries and context help. Test offline listing, missing and unavailable keychains and environment precedence without keychain reads.
- [ ] 1.3 Guard credential updates across processes. Test replacement, deletion and concurrent writers against one account, including interrupted guard recovery.
- [ ] 1.4 Extend output and export redaction. Test that neither loaded credentials nor callback data leak through errors, logs, files or child processes.

## 2. Login

- [ ] 2.1 Add `oauth4webapi`, the loopback callback and system browser launcher. Test state, S256, cancellation, timeout, port and prefix preservation, rejected redirects and listener cleanup.
- [ ] 2.2 Implement named browser and `--token` login with shared HTTP and WebSocket checks. Prove rejected candidates preserve prior credentials, superseded results fail safely and environment overrides cannot mask invalid input.
- [ ] 2.3 Remove `token-set` and update dev setup, root and context help, recovery hints, README and fixtures. Test the removed command, hidden prompt, stdin, rejected argument values, JSON output and the offline help examples.

## 3. Renewal and logout

- [ ] 3.1 Integrate on-demand refresh after offline preflight. Test both sides of the 60-second threshold, original client ID, a non-rotating grant, concurrent refresh, transient errors and revoked grants without implicit login or command replay.
- [ ] 3.2 Implement logout and replacement cleanup. Test manual removal, OAuth revocation, failed cleanup, repeat logout, offline deletion, changed URLs and a late refresh racing logout.
- [ ] 3.3 Document credential effects and recovery in command help and diagnostics. Test that manual, environment, OAuth and admin failures suggest the correct action and do not disclose provider payloads.

## 4. Integration verification

- [ ] 4.1 Run `npm run check` and `openspec validate browser-login --strict`. Verify the release bundle includes the OAuth client but no browser automation dependency.
- [ ] 4.2 Exercise the built CLI with an isolated account against a disposable HA fixture: sign in via browser, verify across processes, refresh, log out and confirm revocation. Repeat with `--token` and verify manual logout does not revoke the token in HA.
- [ ] 4.3 Confirm ordinary read operations with existing credentials on HAOS and Container. Check that any merged read-only context rules still allow authentication but reject remote resource writes before network access.
